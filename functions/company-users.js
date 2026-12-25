import { onCall, HttpsError } from "firebase-functions/v2/https";
import { initializeApp, getApps } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { randomBytes } from "node:crypto";

if (!getApps().length) initializeApp();
const db = getFirestore();
const authAdmin = getAuth();
const OWNER_UID = "nJWEZWpWwNSeGyTUymh1e2uyhes1";
const ROLES = ["company_admin", "manager", "staff", "viewer"];
const STATUSES = ["active", "suspended", "cancelled", "invitation_pending"];
const MODULES = ["dashboard","pos","inventory","customers","sales","reports","savings","payments","discounts","refunds","userManagement","settings","backup"];
const ACTIONS = ["view","add","edit","delete"];

function clean(value, max = 160) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function requireUser(request) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in with your own employee account first.");
  return request.auth.uid;
}
function defaults(role) {
  const rights = {
    company_admin: ["view","add","edit","delete"],
    manager: ["view","add","edit"],
    staff: ["view","add"],
    viewer: ["view"]
  }[role] || ["view"];
  return Object.fromEntries(MODULES.map(module => [
    module, Object.fromEntries(ACTIONS.map(action => [action, rights.includes(action)]))
  ]));
}
async function accessFor(uid, companyId) {
  if (uid === OWNER_UID) return { owner: true, role: "platform_owner" };
  const company = await db.collection("companies").doc(companyId).get();
  if (!company.exists || company.data().status !== "active") {
    throw new HttpsError("failed-precondition", "This company workspace is not active.");
  }
  const snap = await db.collection("companyMemberships").doc(uid + "_" + companyId).get();
  if (!snap.exists || snap.data().status !== "active") {
    throw new HttpsError("permission-denied", "You do not have active access to this company.");
  }
  return { owner: false, role: snap.data().role, membership: snap.data() };
}
async function requireCompanyAdmin(uid, companyId) {
  const access = await accessFor(uid, companyId);
  if (!access.owner && access.role !== "company_admin") {
    throw new HttpsError("permission-denied", "Only this company's administrator can manage its employees.");
  }
  return access;
}
function publicMembership(doc) {
  const data = doc.data() || {};
  return {
    id: doc.id,
    uid: clean(data.uid, 128),
    companyId: clean(data.companyId, 128),
    companyName: clean(data.companyName, 100),
    email: clean(data.email, 160),
    role: clean(data.role, 40),
    status: clean(data.status, 40),
    permissions: data.permissions && typeof data.permissions === "object" ? data.permissions : {},
    createdAt: data.createdAt?.toDate?.()?.toISOString?.() || null
  };
}

export const listMyCompanyWorkspaces = onCall(async request => {
  const uid = requireUser(request);
  if (uid === OWNER_UID) {
    const snap = await db.collection("companies").orderBy("createdAt", "desc").limit(200).get();
    return { companies: snap.docs.map(doc => ({ id: doc.id, name: clean(doc.data().name, 100), status: clean(doc.data().status, 30), role: "platform_owner" })) };
  }
  const memberships = await db.collection("companyMemberships").where("uid", "==", uid).where("status", "==", "active").limit(100).get();
  const companies = [];
  for (const member of memberships.docs) {
    const data = member.data();
    const companyId = clean(data.companyId, 128);
    if (!companyId) continue;
    const company = await db.collection("companies").doc(companyId).get();
    if (company.exists && company.data().status === "active") {
      companies.push({ id: companyId, name: clean(company.data().name, 100), status: "active", role: clean(data.role, 40) });
    }
  }
  return { companies };
});

export const listCompanyStaff = onCall(async request => {
  const uid = requireUser(request);
  const companyId = clean(request.data?.companyId, 128);
  if (!companyId) throw new HttpsError("invalid-argument", "Company ID is required.");
  await requireCompanyAdmin(uid, companyId);
  const [company, memberships] = await Promise.all([
    db.collection("companies").doc(companyId).get(),
    db.collection("companyMemberships").where("companyId", "==", companyId).limit(300).get()
  ]);
  if (!company.exists) throw new HttpsError("not-found", "Company not found.");
  return { companyId, companyName: clean(company.data().name, 100), users: memberships.docs.map(publicMembership).filter(user => user.status !== "accepted") };
});

export const inviteCompanyStaff = onCall(async request => {
  const uid = requireUser(request);
  const companyId = clean(request.data?.companyId, 128);
  const email = clean(request.data?.email, 160).toLowerCase();
  const role = clean(request.data?.role, 40);
  if (!companyId || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !ROLES.includes(role)) {
    throw new HttpsError("invalid-argument", "Choose a company, valid email and supported role.");
  }
  const access = await requireCompanyAdmin(uid, companyId);
  if (!access.owner && role === "company_admin") {
    throw new HttpsError("permission-denied", "Only the platform owner can appoint another company administrator.");
  }
  const companyRef = db.collection("companies").doc(companyId);
  const company = await companyRef.get();
  if (!company.exists || company.data().status !== "active") {
    throw new HttpsError("failed-precondition", "The company must be active before staff can be invited.");
  }
  const found = await db.collection("companyMemberships").where("companyId", "==", companyId).where("email", "==", email).limit(1).get();
  if (found.docs.some(doc => {
    const old = doc.data() || {};
    return old.status === "active" || old.status === "suspended" ||
      (old.status === "invitation_pending" && old.uid);
  })) {
    throw new HttpsError("already-exists", "This email already has an active, suspended or pending membership in this company. Review the existing membership instead of creating a duplicate.");
  }

  let user;
  let accountCreated = false;
  try {
    user = await authAdmin.getUserByEmail(email);
    if (user.disabled) throw new HttpsError("failed-precondition", "This Firebase account is disabled. Ask the platform owner to review it.");
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    if (error.code !== "auth/user-not-found") throw error;
    user = await authAdmin.createUser({
      email,
      password: randomBytes(36).toString("base64url"),
      emailVerified: false,
      disabled: false
    });
    accountCreated = true;
  }

  // Check the UID-based membership too. Keep this separate from the email-based
  // invitation document so accepting a re-invitation cannot overwrite itself.
  const existingMember = await db.collection("companyMemberships").doc(user.uid + "_" + companyId).get();
  if (existingMember.exists && ["active", "suspended", "invitation_pending"].includes(existingMember.data().status)) {
    throw new HttpsError("already-exists", "This Firebase account already has a membership in this company. Review or reactivate that membership instead.");
  }

  const continueUrl = "https://mubarak2058.github.io/Goldbizna/login.html?acceptInvite=1&companyId=" + encodeURIComponent(companyId);
  const settings = { url: continueUrl, handleCodeInApp: false };
  let passwordSetupLink;
  let emailVerificationLink = null;
  try {
    passwordSetupLink = await authAdmin.generatePasswordResetLink(email, settings);
    if (!user.emailVerified) emailVerificationLink = await authAdmin.generateEmailVerificationLink(email, settings);
  } catch (error) {
    if (accountCreated) {
      try { await authAdmin.deleteUser(user.uid); } catch (_) {}
    }
    throw new HttpsError("internal", "Firebase could not create secure setup links. Check Authentication email templates and authorized domains.");
  }

  // The email-based invitation record is deliberately separate from
  // the UID-based active membership written by acceptCompanyInvitation.
  const membershipRef = db.collection("companyMemberships").doc(email + "_" + companyId);
  const priorInvite = await membershipRef.get();
  await membershipRef.set({
    companyId,
    companyName: clean(company.data().name, 100),
    email,
    uid: user.uid,
    role,
    status: "invitation_pending",
    permissions: defaults(role),
    invitedBy: uid,
    createdAt: priorInvite.exists ? (priorInvite.data().createdAt || FieldValue.serverTimestamp()) : FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  await db.collection("platformAuditLogs").add({
    action: "membership.invited",
    companyId,
    email,
    role,
    authUid: user.uid,
    accountCreated,
    actorUid: uid,
    createdAt: FieldValue.serverTimestamp()
  });
  return {
    companyId, email, role, status: "invitation_pending",
    authUid: user.uid, accountCreated,
    passwordSetupLink, emailVerificationLink,
    delivery: "manual_link_sharing"
  };
});

export const updateCompanyStaff = onCall(async request => {
  const uid = requireUser(request);
  const companyId = clean(request.data?.companyId, 128);
  const membershipId = clean(request.data?.membershipId, 180);
  const role = clean(request.data?.role, 40);
  const status = clean(request.data?.status, 40);
  const permissions = request.data?.permissions;
  if (!companyId || !membershipId || !ROLES.includes(role) || !STATUSES.includes(status)) {
    throw new HttpsError("invalid-argument", "Company, membership, role and status are required.");
  }
  const access = await requireCompanyAdmin(uid, companyId);
  if (!access.owner && role === "company_admin") {
    throw new HttpsError("permission-denied", "Only the platform owner can appoint a company administrator.");
  }
  const targetRef = db.collection("companyMemberships").doc(membershipId);
  await db.runTransaction(async tx => {
    const target = await tx.get(targetRef);
    if (!target.exists || target.data().companyId !== companyId) {
      throw new HttpsError("not-found", "Employee membership was not found in this company.");
    }
    if (target.id === uid + "_" + companyId) {
      throw new HttpsError("failed-precondition", "You cannot change your own role or access status.");
    }
    if (target.data().status === "invitation_pending" && status === "active") {
      throw new HttpsError("failed-precondition", "The employee must sign in with the invited email, verify it, and accept the invitation before access can be activated.");
    }
    if (!access.owner && target.data().role === "company_admin") {
      throw new HttpsError("permission-denied", "Company administrators cannot change another administrator.");
    }
    const update = { role, status, updatedAt: FieldValue.serverTimestamp(), updatedBy: uid };
    if (permissions !== undefined) {
      if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) {
        throw new HttpsError("invalid-argument", "Permissions must be a module permission map.");
      }
      const cleaned = {};
      for (const moduleName of MODULES) {
        const rights = permissions[moduleName] || {};
        if (!rights || typeof rights !== "object" || Array.isArray(rights) ||
            ACTIONS.some(action => rights[action] !== undefined && typeof rights[action] !== "boolean")) {
          throw new HttpsError("invalid-argument", "Invalid permissions for " + moduleName + ".");
        }
        cleaned[moduleName] = Object.fromEntries(ACTIONS.map(action => [action, rights[action] === true]));
        if (!cleaned[moduleName].view) cleaned[moduleName] = { view:false, add:false, edit:false, delete:false };
      }
      update.permissions = cleaned;
    } else if (role !== target.data().role) {
      update.permissions = defaults(role);
    }
    tx.update(targetRef, update);
    tx.create(db.collection("platformAuditLogs").doc(), {
      action: "membership.updated",
      companyId,
      email: clean(target.data().email, 160),
      role,
      status,
      actorUid: uid,
      createdAt: FieldValue.serverTimestamp()
    });
  });
  return { companyId, membershipId, role, status };
});
