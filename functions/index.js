// Redeploy trigger: keep the callable multi-company backend in sync with the Control Room.
// Staff invitation flow is deployed with the Control Room setup-link improvements.
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import { defineSecret } from "firebase-functions/params";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { randomBytes, createHash } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import { normalizeKenyanPhone } from "./lib/phone.js";

initializeApp();
const db = getFirestore();

function requireSignedIn(request) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in with a Firebase account first.");
}

const PLATFORM_OWNER_UID = "nJWEZWpWwNSeGyTUymh1e2uyhes1";
function requirePlatformOwner(request) {
  requireSignedIn(request);
  if (request.auth.uid !== PLATFORM_OWNER_UID) {
    throw new HttpsError("permission-denied", "Only the platform owner can use this control-room action.");
  }
}

function cleanText(value, max = 100) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

// Creates only a company registry record. It never copies, edits or deletes
// the existing root-level MABROUK POS collections.
export const createCompany = onCall(async (request) => {
  requirePlatformOwner(request);
  const name = cleanText(request.data?.name, 80);
  const legalName = cleanText(request.data?.legalName, 120);
  const email = cleanText(request.data?.adminEmail, 160).toLowerCase();
  const phone = cleanText(request.data?.phone, 40);
  const companyUrl = cleanText(request.data?.companyUrl, 500);
  const country = cleanText(request.data?.country || "Kenya", 60);
  const currency = cleanText(request.data?.currency || "KES", 8).toUpperCase();

  if (name.length < 2) throw new HttpsError("invalid-argument", "Company name is required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpsError("invalid-argument", "A valid company administrator email is required.");
  }
  if (!/^[A-Z]{3}$/.test(currency)) throw new HttpsError("invalid-argument", "Currency must be a 3-letter code.");
  if (companyUrl && !/^https:\/\//i.test(companyUrl)) throw new HttpsError("invalid-argument", "Company link must use HTTPS.");

  const companyRef = db.collection("companies").doc();
  const membershipRef = db.collection("companyMemberships").doc(email + "_" + companyRef.id);

  await db.runTransaction(async (tx) => {
    tx.create(companyRef, {
      name, legalName, adminEmail: email, phone, companyUrl, country, currency,
      status: "pending",
      plan: "free",
      subscription: { plan: "free", status: "trial", billingCycle: "none", renewalAt: null },
      branding: { mode: "company", displayName: name, logoUrl: "", primaryColor: "#c90024", secondaryColor: "#ffffff" },
      dataModelVersion: 1,
      dataMode: "tenant_scoped",
      createdAt: FieldValue.serverTimestamp(),
      createdBy: request.auth.uid,
      updatedAt: FieldValue.serverTimestamp()
    });
    tx.create(membershipRef, {
      companyId: companyRef.id,
      email,
      role: "company_admin",
      status: "invitation_pending",
      createdAt: FieldValue.serverTimestamp()
    });
    tx.create(db.collection("platformAuditLogs").doc(), {
      action: "company.created",
      companyId: companyRef.id,
      actorUid: request.auth.uid,
      createdAt: FieldValue.serverTimestamp()
    });
  });

  return { companyId: companyRef.id, status: "pending" };
});


export const updateCompanySubscription = onCall(async (request) => {
  requireSignedIn(request);
  requirePlatformOwner(request);
  const companyId = cleanText(request.data?.companyId, 128);
  const plan = cleanText(request.data?.plan, 24);
  const status = cleanText(request.data?.status, 24);
  const billingCycle = cleanText(request.data?.billingCycle || "monthly", 16);
  const renewalAt = cleanText(request.data?.renewalAt, 30);
  if (!companyId || !["free","basic","professional","enterprise"].includes(plan) || !["trial","active","past_due","cancelled"].includes(status) || !["monthly","yearly","none"].includes(billingCycle)) throw new HttpsError("invalid-argument", "Choose valid subscription settings.");
  if (renewalAt && !/^\d{4}-\d{2}-\d{2}$/.test(renewalAt)) throw new HttpsError("invalid-argument", "Renewal date must use YYYY-MM-DD.");
  const ref = db.collection("companies").doc(companyId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Company not found.");
    tx.update(ref, { plan, subscription: { plan, status, billingCycle, renewalAt: renewalAt || null, updatedAt: FieldValue.serverTimestamp(), updatedBy: request.auth.uid }, updatedAt: FieldValue.serverTimestamp(), updatedBy: request.auth.uid });
    tx.create(db.collection("platformAuditLogs").doc(), { action: "company.subscription_updated", companyId, plan, status, actorUid: request.auth.uid, createdAt: FieldValue.serverTimestamp() });
  });
  return { companyId, plan, status, billingCycle, renewalAt: renewalAt || null };
});

export const listCompanies = onCall(async (request) => {
  requirePlatformOwner(request);
  const snap = await db.collection("companies").orderBy("createdAt", "desc").limit(200).get();
  return { companies: snap.docs.map((d) => ({ id: d.id, ...d.data() })) };
});

// Updates a company's profile and visual branding. Only its active company admin can edit it.
export const updateCompanyWorkspace = onCall(async (request) => {
  requireSignedIn(request);
  const companyId = cleanText(request.data?.companyId, 128);
  const name = cleanText(request.data?.name, 80);
  const legalName = cleanText(request.data?.legalName, 120);
  const phone = cleanText(request.data?.phone, 40);
  const companyUrl = cleanText(request.data?.companyUrl, 500);
  const country = cleanText(request.data?.country, 60);
  const currency = cleanText(request.data?.currency, 8).toUpperCase();
  const displayName = cleanText(request.data?.displayName || name, 80);
  const logoUrl = cleanText(request.data?.logoUrl, 500);
  const primaryColor = cleanText(request.data?.primaryColor || "#c90024", 7);
  if (!companyId || name.length < 2 || !/^[A-Z]{3}$/.test(currency)) {
    throw new HttpsError("invalid-argument", "A valid company, name and three-letter currency are required.");
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(primaryColor)) {
    throw new HttpsError("invalid-argument", "Brand color must be a six-digit hex color.");
  }
  if (companyUrl && !/^https:\/\//i.test(companyUrl)) {
    throw new HttpsError("invalid-argument", "Company link must use HTTPS.");
  }
  if (logoUrl && !/^https:\/\//i.test(logoUrl)) {
    throw new HttpsError("invalid-argument", "Logo URL must use HTTPS.");
  }
  const actorUid = request.auth.uid;
  const memberRef = db.collection("companyMemberships").doc(actorUid + "_" + companyId);
  const companyRef = db.collection("companies").doc(companyId);
  await db.runTransaction(async (tx) => {
    const [memberSnap, companySnap] = await Promise.all([tx.get(memberRef), tx.get(companyRef)]);
    const isPlatformOwner = actorUid === PLATFORM_OWNER_UID;
    const isCompanyAdmin = memberSnap.exists && memberSnap.data().status === "active" && memberSnap.data().role === "company_admin";
    if (!isPlatformOwner && !isCompanyAdmin) {
      throw new HttpsError("permission-denied", "Only the platform owner or an active company administrator can edit this workspace.");
    }
    if (!companySnap.exists) throw new HttpsError("not-found", "Company workspace not found.");
    tx.update(companyRef, {
      name, legalName, phone, companyUrl, country, currency,
      branding: { ...(companySnap.data().branding || {}), mode: "company", displayName, logoUrl, primaryColor },
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actorUid
    });
    tx.create(db.collection("platformAuditLogs").doc(), {
      action: "company.workspace_updated", companyId, actorUid,
      createdAt: FieldValue.serverTimestamp()
    });
  });
  return { companyId, status: "updated" };
});

export const setCompanyStatus = onCall(async (request) => {
  requirePlatformOwner(request);
  const companyId = cleanText(request.data?.companyId, 128);
  const status = cleanText(request.data?.status, 20);
  if (!companyId || !["active", "suspended", "pending"].includes(status)) {
    throw new HttpsError("invalid-argument", "Valid company ID and status are required.");
  }
  const ref = db.collection("companies").doc(companyId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Company not found.");
    tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp(), updatedBy: request.auth.uid });
    tx.create(db.collection("platformAuditLogs").doc(), {
      action: "company.status_changed", companyId, status,
      actorUid: request.auth.uid, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { companyId, status };
});

// Returns the latest platform audit events for signed-in control-room users.
export const listPlatformAuditLogs = onCall(async (request) => {
  requirePlatformOwner(request);
  const snap = await db.collection("platformAuditLogs")
    .orderBy("createdAt", "desc")
    .limit(50)
    .get();
  return {
    logs: snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        action: cleanText(data.action, 80),
        companyId: cleanText(data.companyId, 128),
        roomId: cleanText(data.roomId, 128),
        roomName: cleanText(data.roomName, 80),
        actorUid: cleanText(data.actorUid, 128),
        status: cleanText(data.status, 20),
        plan: cleanText(data.plan, 24),
        email: cleanText(data.email, 160),
        createdAt: data.createdAt?.toDate?.()?.toISOString?.() || null
      };
    })
  };
});

// Lists recent company memberships for the signed-in platform console.
export const listPlatformUsers = onCall(async (request) => {
  requirePlatformOwner(request);
  try {
    // Do not orderBy createdAt: older invitation/membership documents may not
    // contain that field. Read a bounded set and sort safely in memory.
    const snap = await db.collection("companyMemberships").limit(300).get();
    const users = snap.docs.map((d) => {
      const data = d.data() || {};
      const createdAt = data.createdAt?.toDate?.()?.toISOString?.() || null;
      return {
        id: d.id,
        uid: cleanText(data.uid, 128),
        companyId: cleanText(data.companyId, 128),
        email: cleanText(data.email, 160),
        role: cleanText(data.role, 40),
        status: cleanText(data.status, 40),
        permissions: data.permissions && typeof data.permissions === "object" ? data.permissions : {},
        createdAt,
        _sortTime: createdAt ? Date.parse(createdAt) : 0
      };
    }).sort((a, b) => b._sortTime - a._sortTime)
      .map(({ _sortTime, ...user }) => user);
    return { users };
  } catch (error) {
    console.error("listPlatformUsers failed", {
      uid: request.auth?.uid || null,
      code: error?.code || null,
      message: error?.message || String(error)
    });
    throw new HttpsError("internal", "Staff directory could not be read. Check Cloud Functions logs for listPlatformUsers.");
  }
});

// Company admins may manage memberships only inside their own company.
// A user cannot change their own membership or promote themselves.
export const updateCompanyMembership = onCall(async (request) => {
  requireSignedIn(request);
  const companyId = cleanText(request.data?.companyId, 128);
  const membershipId = cleanText(request.data?.membershipId, 180);
  const role = cleanText(request.data?.role, 40);
  const status = cleanText(request.data?.status, 40);
  const permissions = request.data?.permissions;
  const allowedRoles = ["company_admin", "manager", "staff", "viewer"];
  const allowedStatuses = ["active", "suspended", "cancelled", "invitation_pending"];
  if (!companyId || !membershipId || !allowedRoles.includes(role) || !allowedStatuses.includes(status)) {
    throw new HttpsError("invalid-argument", "Company, membership, role and status are required.");
  }
  const allowedModules = ["dashboard","pos","inventory","customers","sales","reports","savings","payments","discounts","refunds","userManagement","settings","backup"];
  const cleanPermissions = {};
  if (permissions !== undefined) {
    if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) throw new HttpsError("invalid-argument", "Permissions must be a module permission map.");
    for (const moduleName of allowedModules) {
      const rights = permissions[moduleName] || {};
      if (!rights || typeof rights !== "object" || Array.isArray(rights) || ["view","add","edit","delete"].some(key => rights[key] !== undefined && typeof rights[key] !== "boolean")) throw new HttpsError("invalid-argument", "Invalid permission settings for " + moduleName + ".");
      cleanPermissions[moduleName] = { view: rights.view === true, add: rights.add === true, edit: rights.edit === true, delete: rights.delete === true };
      if (!cleanPermissions[moduleName].view) cleanPermissions[moduleName] = { view:false, add:false, edit:false, delete:false };
    }
  }
  const actorUid = request.auth.uid;
  const actorRef = db.collection("companyMemberships").doc(actorUid + "_" + companyId);
  const targetRef = db.collection("companyMemberships").doc(membershipId);
  await db.runTransaction(async (tx) => {
    const [actorSnap, targetSnap] = await Promise.all([tx.get(actorRef), tx.get(targetRef)]);
    const isPlatformOwner = actorUid === PLATFORM_OWNER_UID;
    const isCompanyAdmin = actorSnap.exists && actorSnap.data().status === "active" && actorSnap.data().role === "company_admin";
    if (!isPlatformOwner && !isCompanyAdmin) {
      throw new HttpsError("permission-denied", "Only the platform owner or an active company administrator can manage memberships for this company.");
    }
    if (!targetSnap.exists || targetSnap.data().companyId !== companyId) {
      throw new HttpsError("not-found", "Membership not found in this company.");
    }
    if (!isPlatformOwner && role === "company_admin") {
      throw new HttpsError("permission-denied", "Only the platform owner can appoint a company administrator.");
    }
    if (!isPlatformOwner && targetSnap.data().role === "company_admin") {
      throw new HttpsError("permission-denied", "Company administrators cannot change another company administrator.");
    }
    if (targetSnap.data().status === "invitation_pending" && status === "active") {
      throw new HttpsError("failed-precondition", "The employee must verify the invited email and accept the invitation before access can be activated.");
    }
    if (targetSnap.id === actorRef.id) {
      throw new HttpsError("failed-precondition", "You cannot change your own membership from this screen.");
    }
    const update = { role, status, updatedAt: FieldValue.serverTimestamp(), updatedBy: actorUid };
    if (permissions !== undefined) {
      update.permissions = cleanPermissions;
    } else if (role !== targetSnap.data().role) {
      // A role change must not leave the previous role's broader permissions behind.
      update.permissions = defaultModulePermissions(role);
    }
    tx.update(targetRef, update);
    tx.create(db.collection("platformAuditLogs").doc(), {
      action: "membership.updated",
      companyId,
      email: cleanText(targetSnap.data().email, 160),
      role,
      status,
      actorUid,
      createdAt: FieldValue.serverTimestamp()
    });
  });
  return { companyId, membershipId, role, status };
});

// A company administrator accepts an invitation only when signed in with
// the exact invited, verified email address. The browser cannot assign roles.
export const acceptCompanyInvitation = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in with the invited account first.");
  const uid = request.auth.uid;
  const email = cleanText(request.auth.token.email, 160).toLowerCase();
  if (!email || request.auth.token.email_verified !== true) {
    throw new HttpsError("failed-precondition", "Verify the invited email address before accepting.");
  }
  const companyId = cleanText(request.data?.companyId, 128);
  if (!companyId) throw new HttpsError("invalid-argument", "Company ID is required.");
  const companyRef = db.collection("companies").doc(companyId);
  const invitationQuery = db.collection("companyMemberships")
    .where("companyId", "==", companyId)
    .where("email", "==", email)
    .where("status", "==", "invitation_pending")
    .limit(1);
  const invitationSnap = await invitationQuery.get();
  if (invitationSnap.empty) throw new HttpsError("not-found", "No pending invitation matches this verified email and company.");
  const invitationRef = invitationSnap.docs[0].ref;
  const membershipRef = db.collection("companyMemberships").doc(uid + "_" + companyId);
  await db.runTransaction(async (tx) => {
    const [companySnap, inviteSnap, memberSnap] = await Promise.all([
      tx.get(companyRef), tx.get(invitationRef), tx.get(membershipRef)
    ]);
    if (!companySnap.exists) throw new HttpsError("not-found", "Company not found.");
    if (companySnap.data().status !== "active") throw new HttpsError("failed-precondition", "This company is not active yet.");
    if (!inviteSnap.exists || inviteSnap.data().status !== "invitation_pending" || inviteSnap.data().email !== email) {
      throw new HttpsError("failed-precondition", "This invitation is no longer available.");
    }
    if (memberSnap.exists && memberSnap.data().status === "active") return;
    tx.set(membershipRef, {
      uid, companyId, email, role: inviteSnap.data().role || "company_admin",
      // Preserve the exact permissions approved by the platform owner.
      // Without this field, permission-aware Firestore rules deny all module access.
      permissions: inviteSnap.data().permissions || defaultModulePermissions(inviteSnap.data().role || "company_admin"),
      status: "active", acceptedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    tx.update(invitationRef, { status: "accepted", acceptedBy: uid, acceptedAt: FieldValue.serverTimestamp() });
    tx.create(db.collection("platformAuditLogs").doc(), {
      action: "company.invitation_accepted", companyId, actorUid: uid, email,
      createdAt: FieldValue.serverTimestamp()
    });
  });
  return { companyId, status: "active" };
});


// Multi-room registry. Rooms are separate workspace entry points and do not
// move or rewrite legacy POS collections.
export const createCompanyRoom = onCall(async (request) => {
  requirePlatformOwner(request);
  const companyId = cleanText(request.data?.companyId, 128);
  const roomName = cleanText(request.data?.roomName, 80);
  const roomUrl = cleanText(request.data?.roomUrl, 500);
  const managerEmail = cleanText(request.data?.managerEmail, 160).toLowerCase();
  const notes = cleanText(request.data?.notes, 300);
  if (!companyId || roomName.length < 2) throw new HttpsError("invalid-argument", "Choose a company and enter a room name.");
  if (!/^https:\/\//i.test(roomUrl)) throw new HttpsError("invalid-argument", "Room link must use HTTPS.");
  if (managerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(managerEmail)) {
    throw new HttpsError("invalid-argument", "Enter a valid manager email address.");
  }
  const companyRef = db.collection("companies").doc(companyId);
  const companySnap = await companyRef.get();
  if (!companySnap.exists) throw new HttpsError("not-found", "Company not found.");
  if (managerEmail) {
    const memberSnap = await db.collection("companyMemberships")
      .where("companyId", "==", companyId).where("email", "==", managerEmail).limit(1).get();
    if (memberSnap.empty || memberSnap.docs[0].data().status !== "active" ||
        !["manager", "company_admin"].includes(memberSnap.docs[0].data().role)) {
      throw new HttpsError("failed-precondition", "The room manager must be an active manager or company administrator in this company.");
    }
  }
  const ref = db.collection("companyRooms").doc();
  await ref.create({
    companyId, companyName: cleanText(companySnap.data().name, 80),
    roomName, roomUrl, managerEmail, notes, status: "active",
    createdAt: FieldValue.serverTimestamp(), createdBy: request.auth.uid,
    updatedAt: FieldValue.serverTimestamp()
  });
  await db.collection("platformAuditLogs").add({
    action: "room.created", companyId, roomId: ref.id, roomName,
    actorUid: request.auth.uid, createdAt: FieldValue.serverTimestamp()
  });
  return { roomId: ref.id, status: "active" };
});

export const listCompanyRooms = onCall(async (request) => {
  requirePlatformOwner(request);
  const snap = await db.collection("companyRooms").orderBy("createdAt", "desc").limit(300).get();
  return { rooms: snap.docs.map(d => ({ id: d.id, ...d.data(),
    createdAt: d.data().createdAt?.toDate?.()?.toISOString?.() || null
  })) };
});

export const updateCompanyRoom = onCall(async (request) => {
  requirePlatformOwner(request);
  const roomId = cleanText(request.data?.roomId, 128);
  const roomName = cleanText(request.data?.roomName, 80);
  const roomUrl = cleanText(request.data?.roomUrl, 500);
  const managerEmail = cleanText(request.data?.managerEmail, 160).toLowerCase();
  const notes = cleanText(request.data?.notes, 300);
  const status = cleanText(request.data?.status, 20);
  if (!roomId || roomName.length < 2 || !/^https:\/\//i.test(roomUrl) ||
      !["active", "suspended"].includes(status)) {
    throw new HttpsError("invalid-argument", "Room details, HTTPS link and valid status are required.");
  }
  const ref = db.collection("companyRooms").doc(roomId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Room not found.");
  if (managerEmail) {
    const memberSnap = await db.collection("companyMemberships")
      .where("companyId", "==", snap.data().companyId).where("email", "==", managerEmail).limit(1).get();
    if (memberSnap.empty || memberSnap.docs[0].data().status !== "active" ||
        !["manager", "company_admin"].includes(memberSnap.docs[0].data().role)) {
      throw new HttpsError("failed-precondition", "The room manager must be an active manager or company administrator in this company.");
    }
  }
  await ref.update({ roomName, roomUrl, managerEmail, notes, status,
    updatedAt: FieldValue.serverTimestamp(), updatedBy: request.auth.uid });
  await db.collection("platformAuditLogs").add({
    action: "room.updated", companyId: snap.data().companyId, roomId, roomName, status,
    actorUid: request.auth.uid, createdAt: FieldValue.serverTimestamp()
  });
  return { roomId, status };
});

// Adds a pending company membership from the platform owner control room.
function defaultModulePermissions(role) {
  const modules = ["dashboard","pos","inventory","customers","sales","reports","savings","payments","discounts","refunds","userManagement","settings","backup"];
  const rights = { company_admin:["view","add","edit","delete"], manager:["view","add","edit"], staff:["view","add"], viewer:["view"] }[role] || ["view"];
  return Object.fromEntries(modules.map(name => [name, Object.fromEntries(["view","add","edit","delete"].map(action => [action, rights.includes(action)]))]));
}

export const createCompanyInvitation = onCall(async (request) => {
  requirePlatformOwner(request);
  const companyId = cleanText(request.data?.companyId, 128);
  const email = cleanText(request.data?.email, 160).toLowerCase();
  const role = cleanText(request.data?.role, 40);
  if (!companyId || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !["company_admin", "manager", "staff", "viewer"].includes(role)) {
    throw new HttpsError("invalid-argument", "Choose a company, enter a valid email and select a role.");
  }
  const company = await db.collection("companies").doc(companyId).get();
  if (!company.exists) throw new HttpsError("not-found", "Company not found.");
  const found = await db.collection("companyMemberships").where("companyId", "==", companyId).where("email", "==", email).limit(1).get();
  if (!found.empty) {
    const existingMembership = found.docs[0].data();
    // createCompany creates a placeholder pending company-admin membership.
    // Allow that placeholder (which has no uid yet) to be completed by this
    // invitation flow, while still blocking duplicate active or provisioned invites.
    if (existingMembership.status === "active" ||
        (existingMembership.status === "invitation_pending" && existingMembership.uid)) {
      throw new HttpsError("already-exists", "This email already has an active membership or pending invitation.");
    }
  }

  // Provision the Firebase Authentication identity on the trusted server.
  // The random temporary password is never returned or stored in Firestore.
  const adminAuth = getAuth();
  let authUser;
  let accountCreated = false;
  try {
    authUser = await adminAuth.getUserByEmail(email);
    if (authUser.disabled) {
      throw new HttpsError("failed-precondition", "This Firebase account is disabled. Review its status before inviting it.");
    }
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    if (error.code !== "auth/user-not-found") throw error;
    authUser = await adminAuth.createUser({
      email,
      password: randomBytes(36).toString("base64url"),
      emailVerified: false,
      disabled: false
    });
    accountCreated = true;
  }

  const continueUrl = "https://mubarak2058.github.io/Goldbizna/login.html?acceptInvite=1&companyId=" + encodeURIComponent(companyId);
  const actionSettings = { url: continueUrl, handleCodeInApp: false };
  let passwordSetupLink = null;
  let emailVerificationLink = null;
  try {
    passwordSetupLink = await adminAuth.generatePasswordResetLink(email, actionSettings);
    if (!authUser.emailVerified) {
      emailVerificationLink = await adminAuth.generateEmailVerificationLink(email, actionSettings);
    }
  } catch (error) {
    if (accountCreated) {
      try { await adminAuth.deleteUser(authUser.uid); } catch (_) {}
    }
    throw new HttpsError("internal", "The account was created but Firebase could not generate setup links. Check Firebase Authentication email templates and authorized domains.");
  }

  const ref = db.collection("companyMemberships").doc(email + "_" + companyId);
  await ref.set({
    companyId, companyName: cleanText(company.data().name, 80), email,
    uid: authUser.uid, role, status: "invitation_pending",
    permissions: defaultModulePermissions(role),
    createdAt: FieldValue.serverTimestamp(), invitedBy: request.auth.uid,
    updatedAt: FieldValue.serverTimestamp()
  });
  await db.collection("platformAuditLogs").add({
    action: "membership.invited", companyId, email, role,
    authUid: authUser.uid, accountCreated, actorUid: request.auth.uid,
    createdAt: FieldValue.serverTimestamp()
  });
  return {
    companyId, email, role, status: "invitation_pending",
    authUid: authUser.uid, accountCreated,
    passwordSetupLink, emailVerificationLink,
    delivery: "manual_link_sharing"
  };
});



// Deployment note: this callable is deployed separately from the static GitHub Pages app.
// Creates a staff account membership directly (no invitation record or manual links).
// The browser creates the Auth identity in a secondary Firebase Auth instance and
// sends Firebase's verification/password-setup emails automatically. This callable
// only validates that identity and assigns company-scoped permissions.
export const createCompanyEmployee = onCall(async (request) => {
  requirePlatformOwner(request);
  const companyId = cleanText(request.data?.companyId, 128);
  const email = cleanText(request.data?.email, 160).toLowerCase();
  const role = cleanText(request.data?.role, 40);
  const authUid = cleanText(request.data?.authUid, 128);

  if (!companyId || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email) ||
      !["company_admin", "manager", "staff", "viewer"].includes(role)) {
    throw new HttpsError("invalid-argument", "Choose an active company, enter a valid employee email and select a role.");
  }

  const companyRef = db.collection("companies").doc(companyId);
  const adminAuth = getAuth();
  let employee;
  try {
    employee = authUid
      ? await adminAuth.getUser(authUid)
      : await adminAuth.getUserByEmail(email);
  } catch (error) {
    if (error.code === "auth/user-not-found") {
      throw new HttpsError("not-found", "The employee Firebase account was not found. Create the account first.");
    }
    throw new HttpsError("internal", "Firebase could not verify the employee account.");
  }

  if ((employee.email || "").toLowerCase() !== email) {
    throw new HttpsError("permission-denied", "The employee account email does not match the requested email.");
  }
  if (employee.disabled) {
    throw new HttpsError("failed-precondition", "This Firebase account is disabled. Review it before assigning company access.");
  }
  if (employee.uid === PLATFORM_OWNER_UID) {
    throw new HttpsError("failed-precondition", "The platform owner account cannot be added as an employee.");
  }
  // Existing accounts may be attached only after their email address is verified.
  if (!authUid && employee.emailVerified !== true) {
    throw new HttpsError("failed-precondition", "This email already has an unverified Firebase account. The account was not changed. Verify it first, then try again.");
  }

  const memberRef = db.collection("companyMemberships").doc(employee.uid + "_" + companyId);
  const legacyInviteRef = db.collection("companyMemberships").doc(email + "_" + companyId);
  let alreadyAssigned = false;

  await db.runTransaction(async (tx) => {
    const [companySnap, memberSnap, legacyInviteSnap] = await Promise.all([
      tx.get(companyRef), tx.get(memberRef), tx.get(legacyInviteRef)
    ]);
    if (!companySnap.exists) throw new HttpsError("not-found", "Company not found.");
    if (companySnap.data().status !== "active") {
      throw new HttpsError("failed-precondition", "Activate this company before creating employee accounts.");
    }

    if (memberSnap.exists) {
      const existing = memberSnap.data();
      if (existing.uid === employee.uid && existing.email === email && existing.status === "active") {
        alreadyAssigned = true;
        return;
      }
      throw new HttpsError("already-exists", "This employee already has a membership in the selected company.");
    }

    tx.create(memberRef, {
      uid: employee.uid,
      companyId,
      companyName: cleanText(companySnap.data().name, 80),
      email,
      role,
      status: "active",
      requireEmailVerification: true,
      permissions: defaultModulePermissions(role),
      createdAt: FieldValue.serverTimestamp(),
      createdBy: request.auth.uid,
      updatedAt: FieldValue.serverTimestamp()
    });

    // Convert an older placeholder invitation if one exists; never delete its audit trail.
    if (legacyInviteSnap.exists && legacyInviteSnap.data().status === "invitation_pending") {
      tx.update(legacyInviteRef, {
        status: "converted_to_employee",
        convertedToUid: employee.uid,
        convertedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    }

    tx.create(db.collection("platformAuditLogs").doc(), {
      action: "membership.employee_created",
      companyId,
      email,
      role,
      employeeUid: employee.uid,
      actorUid: request.auth.uid,
      createdAt: FieldValue.serverTimestamp()
    });
  });

  return {
    companyId,
    email,
    uid: employee.uid,
    role,
    status: "active",
    emailVerified: employee.emailVerified === true,
    alreadyAssigned
  };
});


// Live staff presence. The browser sends a heartbeat every 30 seconds;
// sessions older than 90 seconds are treated as offline.
export const updateStaffPresence = onCall(async (request) => {
  requireSignedIn(request);
  const sessionId = cleanText(request.data?.sessionId, 100);
  const page = cleanText(request.data?.page || "POS", 60);
  const device = cleanText(request.data?.device || "Browser", 80);
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(sessionId)) {
    throw new HttpsError("invalid-argument", "A valid session ID is required.");
  }
  const uid = request.auth.uid;
  const ref = db.collection("staffPresence").doc(uid + "_" + sessionId);
  const snap = await ref.get();
  await ref.set({
    uid,
    email: cleanText(request.auth.token.email, 160),
    displayName: cleanText(request.auth.token.name || request.data?.displayName || request.auth.token.email || "Staff", 100),
    sessionId, page, device, status: "online",
    startedAt: snap.exists ? (snap.data().startedAt || FieldValue.serverTimestamp()) : FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  return { status: "online" };
});

export const endStaffPresence = onCall(async (request) => {
  requireSignedIn(request);
  const sessionId = cleanText(request.data?.sessionId, 100);
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(sessionId)) {
    throw new HttpsError("invalid-argument", "A valid session ID is required.");
  }
  const ref = db.collection("staffPresence").doc(request.auth.uid + "_" + sessionId);
  const snap = await ref.get();
  if (snap.exists) await ref.set({ status: "offline", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { status: "offline" };
});

export const listLiveStaffPresence = onCall(async (request) => {
  requirePlatformOwner(request);
  const snap = await db.collection("staffPresence").limit(500).get();
  const cutoff = Date.now() - 90000;
  const sessions = snap.docs.map(d => {
    const data = d.data();
    const lastSeen = data.updatedAt?.toDate?.()?.toISOString?.() || null;
    const startedAt = data.startedAt?.toDate?.()?.toISOString?.() || null;
    const fresh = data.status === "online" && lastSeen && Date.parse(lastSeen) >= cutoff;
    return {
      id: d.id, uid: cleanText(data.uid, 128), email: cleanText(data.email, 160),
      displayName: cleanText(data.displayName, 100), page: cleanText(data.page, 60),
      device: cleanText(data.device, 80), status: fresh ? "online" : "offline",
      startedAt, lastSeen, durationSeconds: startedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000)) : 0
    };
  });
  sessions.sort((a,b) => (a.status === "online" ? 0 : 1) - (b.status === "online" ? 0 : 1) || Date.parse(b.lastSeen || 0) - Date.parse(a.lastSeen || 0));
  return { sessions };
});

// A single M-Pesa transaction code can be claimed by only one sale globally.
// Firestore transaction makes simultaneous attempts from different tills safe.
export const registerMpesaCode = onCall(async (request) => {
  requireSignedIn(request);
  const code = cleanText(request.data?.code, 40).toUpperCase().replace(/\s+/g, "");
  const saleId = cleanText(request.data?.saleId, 100);
  const phone = cleanText(request.data?.phone, 30);
  const amount = Number(request.data?.amount || 0);
  if (!/^[A-Z0-9]{6,20}$/.test(code) || !saleId || !Number.isFinite(amount) || amount <= 0) {
    throw new HttpsError("invalid-argument", "Enter a valid M-Pesa code and sale details.");
  }
  const hash = createHash("sha256").update(code).digest("hex");
  const ref = db.collection("mpesaCodeRegistry").doc(hash);
  const alertRef = db.collection("mpesaAlerts").doc();
  const result = await db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists) {
      const old = existing.data();
      if (old.saleId === saleId) return { duplicate: false, alreadyRegistered: true };
      tx.create(alertRef, {
        code, saleId, existingSaleId: cleanText(old.saleId, 100),
        existingUid: cleanText(old.uid, 128), existingEmail: cleanText(old.email, 160),
        attemptedUid: request.auth.uid, attemptedEmail: cleanText(request.auth.token.email, 160),
        phone, amount, existingPhone: cleanText(old.phone, 30),
        existingAmount: Number(old.amount || 0), status: "open",
        createdAt: FieldValue.serverTimestamp()
      });
      return { duplicate: true, alertId: alertRef.id, existingSaleId: cleanText(old.saleId, 100) };
    }
    tx.create(ref, {
      code, saleId, uid: request.auth.uid,
      email: cleanText(request.auth.token.email, 160),
      phone, amount, createdAt: FieldValue.serverTimestamp()
    });
    return { duplicate: false, registered: true };
  });
  return result;
});

export const releaseMpesaCode = onCall(async (request) => {
  requireSignedIn(request);
  const code = cleanText(request.data?.code, 40).toUpperCase().replace(/\s+/g, "");
  const saleId = cleanText(request.data?.saleId, 100);
  const hash = createHash("sha256").update(code).digest("hex");
  const ref = db.collection("mpesaCodeRegistry").doc(hash);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && snap.data().uid === request.auth.uid && snap.data().saleId === saleId) tx.delete(ref);
  });
  return { released: true };
});

export const listMpesaDuplicateAlerts = onCall(async (request) => {
  requirePlatformOwner(request);
  const snap = await db.collection("mpesaAlerts").orderBy("createdAt", "desc").limit(100).get();
  return { alerts: snap.docs.map(d => {
    const x = d.data();
    return {
      id: d.id, code: cleanText(x.code, 40), saleId: cleanText(x.saleId, 100),
      existingSaleId: cleanText(x.existingSaleId, 100),
      existingEmail: cleanText(x.existingEmail, 160), attemptedEmail: cleanText(x.attemptedEmail, 160),
      phone: cleanText(x.phone, 30), existingPhone: cleanText(x.existingPhone, 30),
      amount: Number(x.amount || 0), existingAmount: Number(x.existingAmount || 0),
      status: cleanText(x.status, 20), createdAt: x.createdAt?.toDate?.()?.toISOString?.() || null
    };
  }) };
});

export const resolveMpesaDuplicateAlert = onCall(async (request) => {
  requirePlatformOwner(request);
  const alertId = cleanText(request.data?.alertId, 128);
  if (!alertId) throw new HttpsError("invalid-argument", "Alert ID is required.");
  const ref = db.collection("mpesaAlerts").doc(alertId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Alert not found.");
  await ref.update({ status: "reviewed", reviewedBy: request.auth.uid, reviewedAt: FieldValue.serverTimestamp() });
  return { status: "reviewed" };
});


// -----------------------------------------------------------------------------
// TENANT FOUNDATION (Phase 1)
// New company-scoped records live below companies/{companyId}/....
// Legacy root-level POS collections are intentionally untouched during migration.
// -----------------------------------------------------------------------------

async function requireActiveCompany(companyId) {
  const ref = db.collection("companies").doc(companyId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Company not found.");
  if (snap.data().status !== "active") throw new HttpsError("failed-precondition", "This company workspace is not active.");
  return { ref, data: snap.data() };
}

async function requireCompanyManager(request, companyId) {
  requireSignedIn(request);
  const { data } = await requireActiveCompany(companyId);
  if (request.auth.uid === PLATFORM_OWNER_UID) return { role: "platform_owner", company: data };
  const member = await db.collection("companyMemberships").doc(request.auth.uid + "_" + companyId).get();
  if (!member.exists || member.data().status !== "active" ||
      !["company_admin", "manager"].includes(member.data().role)) {
    throw new HttpsError("permission-denied", "An active company administrator or manager is required.");
  }
  return { role: member.data().role, company: data };
}

async function requireCompanyMember(request, companyId) {
  requireSignedIn(request);
  await requireActiveCompany(companyId);
  if (request.auth.uid === PLATFORM_OWNER_UID) return { role: "platform_owner" };
  const member = await db.collection("companyMemberships").doc(request.auth.uid + "_" + companyId).get();
  if (!member.exists || member.data().status !== "active") {
    throw new HttpsError("permission-denied", "You are not an active member of this company.");
  }
  return { role: member.data().role };
}

// Create a branch/outlet inside a company. This does not move legacy POS data.
export const createCompanyBranch = onCall(async (request) => {
  const companyId = cleanText(request.data?.companyId, 128);
  const name = cleanText(request.data?.name, 80);
  const code = cleanText(request.data?.code, 24).toUpperCase();
  const address = cleanText(request.data?.address, 200);
  const managerUid = cleanText(request.data?.managerUid, 128);
  if (!companyId || name.length < 2) throw new HttpsError("invalid-argument", "Company and branch name are required.");
  await requireCompanyManager(request, companyId);
  if (managerUid) {
    const manager = await db.collection("companyMemberships").doc(managerUid + "_" + companyId).get();
    if (!manager.exists || manager.data().status !== "active" ||
        !["company_admin", "manager"].includes(manager.data().role)) {
      throw new HttpsError("failed-precondition", "Branch manager must be an active manager in this company.");
    }
  }
  const ref = db.collection("companies").doc(companyId).collection("branches").doc();
  await ref.create({
    companyId, name, code, address, managerUid: managerUid || null,
    status: "active", createdAt: FieldValue.serverTimestamp(),
    createdBy: request.auth.uid, updatedAt: FieldValue.serverTimestamp()
  });
  await db.collection("platformAuditLogs").add({
    action: "branch.created", companyId, branchId: ref.id, branchName: name,
    actorUid: request.auth.uid, createdAt: FieldValue.serverTimestamp()
  });
  return { branchId: ref.id, status: "active" };
});

export const listCompanyBranches = onCall(async (request) => {
  const companyId = cleanText(request.data?.companyId, 128);
  if (!companyId) throw new HttpsError("invalid-argument", "Company ID is required.");
  await requireCompanyMember(request, companyId);
  const snap = await db.collection("companies").doc(companyId)
    .collection("branches").orderBy("createdAt", "desc").limit(200).get();
  return { branches: snap.docs.map(d => ({ id: d.id, ...d.data(),
    createdAt: d.data().createdAt?.toDate?.()?.toISOString?.() || null
  })) };
});

export const updateCompanyBranch = onCall(async (request) => {
  const companyId = cleanText(request.data?.companyId, 128);
  const branchId = cleanText(request.data?.branchId, 128);
  const name = cleanText(request.data?.name, 80);
  const code = cleanText(request.data?.code, 24).toUpperCase();
  const address = cleanText(request.data?.address, 200);
  const managerUid = cleanText(request.data?.managerUid, 128);
  const status = cleanText(request.data?.status, 20);
  if (!companyId || !branchId || name.length < 2 || !["active", "suspended"].includes(status)) {
    throw new HttpsError("invalid-argument", "Valid company, branch, name and status are required.");
  }
  await requireCompanyManager(request, companyId);
  if (managerUid) {
    const manager = await db.collection("companyMemberships").doc(managerUid + "_" + companyId).get();
    if (!manager.exists || manager.data().status !== "active" ||
        !["company_admin", "manager"].includes(manager.data().role)) {
      throw new HttpsError("failed-precondition", "Branch manager must be an active manager in this company.");
    }
  }
  const ref = db.collection("companies").doc(companyId).collection("branches").doc(branchId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Branch not found in this company.");
  await ref.update({ name, code, address, managerUid: managerUid || null, status,
    updatedAt: FieldValue.serverTimestamp(), updatedBy: request.auth.uid });
  await db.collection("platformAuditLogs").add({
    action: "branch.updated", companyId, branchId, branchName: name, status,
    actorUid: request.auth.uid, createdAt: FieldValue.serverTimestamp()
  });
  return { branchId, status };
});

// Seller payment controls: only the configured methods are returned to that seller.
// POS frontends must call getSellerPaymentOptions and render only its returned list.
const SELLER_PAYMENT_METHODS = ["cash", "mpesa", "card", "bank", "credit"];
export const setSellerPaymentOptions = onCall(async (request) => {
  const companyId = cleanText(request.data?.companyId, 128);
  const sellerUid = cleanText(request.data?.sellerUid, 128);
  const enabledMethods = request.data?.enabledMethods;
  if (!companyId || !sellerUid || !Array.isArray(enabledMethods) ||
      enabledMethods.some(x => !SELLER_PAYMENT_METHODS.includes(x)) ||
      new Set(enabledMethods).size !== enabledMethods.length) {
    throw new HttpsError("invalid-argument", "Choose a seller and valid, non-duplicate payment methods.");
  }
  await requireCompanyManager(request, companyId);
  const seller = await db.collection("companyMemberships").doc(sellerUid + "_" + companyId).get();
  if (!seller.exists || seller.data().status !== "active") {
    throw new HttpsError("not-found", "Active seller membership not found in this company.");
  }
  const ref = db.collection("companies").doc(companyId)
    .collection("sellerPaymentSettings").doc(sellerUid);
  await ref.set({
    companyId, sellerUid, enabledMethods,
    updatedAt: FieldValue.serverTimestamp(), updatedBy: request.auth.uid
  });
  await db.collection("platformAuditLogs").add({
    action: "seller.payment_methods_updated", companyId, sellerUid,
    enabledMethods, actorUid: request.auth.uid, createdAt: FieldValue.serverTimestamp()
  });
  return { sellerUid, enabledMethods };
});

export const getSellerPaymentOptions = onCall(async (request) => {
  const companyId = cleanText(request.data?.companyId, 128);
  if (!companyId) throw new HttpsError("invalid-argument", "Company ID is required.");
  await requireCompanyMember(request, companyId);
  const sellerUid = request.auth.uid;
  const ref = db.collection("companies").doc(companyId)
    .collection("sellerPaymentSettings").doc(sellerUid);
  const snap = await ref.get();
  const enabledMethods = snap.exists && Array.isArray(snap.data().enabledMethods)
    ? snap.data().enabledMethods.filter(x => SELLER_PAYMENT_METHODS.includes(x))
    : [...SELLER_PAYMENT_METHODS];
  return { companyId, sellerUid, enabledMethods };
});

// -----------------------------------------------------------------------------
// OFFLINE SYNC FOUNDATION — company workspaces only.
// This records terminal heartbeats and immutable incoming operations. It does
// NOT apply queued business changes to inventory/sales until a later validated
// sync-apply workflow is implemented and tested.
// -----------------------------------------------------------------------------
function validSyncId(value, label) {
  const id = cleanText(value, 120);
  if (!/^[A-Za-z0-9_-]{6,120}$/.test(id)) {
    throw new HttpsError("invalid-argument", "A valid " + label + " is required.");
  }
  return id;
}

function isoOrNull(value) {
  return value?.toDate?.()?.toISOString?.() || null;
}

export const registerSyncTerminal = onCall(async (request) => {
  const companyId = cleanText(request.data?.companyId, 128);
  const terminalId = validSyncId(request.data?.terminalId, "terminal ID");
  const branchId = cleanText(request.data?.branchId, 128);
  const label = cleanText(request.data?.label || "POS terminal", 80);
  const device = cleanText(request.data?.device || "Unknown device", 120);
  const page = cleanText(request.data?.page || "POS", 40);
  const pendingCount = Number(request.data?.pendingCount || 0);
  if (!companyId || !Number.isInteger(pendingCount) || pendingCount < 0 || pendingCount > 10000) {
    throw new HttpsError("invalid-argument", "Company and a valid pending transaction count are required.");
  }
  const { data: company } = await requireActiveCompany(companyId);
  const member = await requireCompanyMember(request, companyId);
  const ref = db.collection("companies").doc(companyId).collection("syncTerminals").doc(terminalId);
  await ref.set({
    companyId, companyName: cleanText(company.name, 80), branchId,
    terminalId, label, device, page, uid: request.auth.uid,
    role: member.role, status: "online", pendingCount,
    lastSeenAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  return { status: "online", terminalId };
});

export const submitOfflineSyncBatch = onCall(async (request) => {
  const companyId = cleanText(request.data?.companyId, 128);
  const terminalId = validSyncId(request.data?.terminalId, "terminal ID");
  const branchId = cleanText(request.data?.branchId, 128);
  const operations = request.data?.operations;
  if (!companyId || !Array.isArray(operations) || operations.length < 1 || operations.length > 50) {
    throw new HttpsError("invalid-argument", "Submit between 1 and 50 offline operations.");
  }
  await requireCompanyMember(request, companyId);
  const allowedTypes = ["sale", "inventory", "customer", "stockMovement"];
  const result = { accepted: 0, duplicates: 0, conflicts: 0 };
  const companyRef = db.collection("companies").doc(companyId);
  for (const raw of operations) {
    const operationId = validSyncId(raw?.operationId, "operation ID");
    const entityType = cleanText(raw?.entityType, 30);
    const entityId = cleanText(raw?.entityId, 128);
    const payload = raw?.payload;
    if (!allowedTypes.includes(entityType) || !entityId || !payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new HttpsError("invalid-argument", "Each operation needs a supported entity type, entity ID and object payload.");
    }
    const serialized = JSON.stringify(payload);
    if (serialized.length > 180000) throw new HttpsError("invalid-argument", "An offline operation is too large.");
    const payloadHash = createHash("sha256").update(serialized).digest("hex");
    const queueRef = companyRef.collection("syncQueue").doc(operationId);
    const conflictRef = companyRef.collection("syncConflicts").doc();
    const outcome = await db.runTransaction(async (tx) => {
      const existing = await tx.get(queueRef);
      if (!existing.exists) {
        tx.create(queueRef, {
          companyId, branchId, terminalId, operationId, entityType, entityId,
          baseVersion: cleanText(raw?.baseVersion, 100),
          payload, payloadHash, status: "pending",
          submittedBy: request.auth.uid,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp()
        });
        return "accepted";
      }
      const old = existing.data();
      if (old.payloadHash === payloadHash) return "duplicate";
      tx.create(conflictRef, {
        companyId, branchId, terminalId, operationId, entityType, entityId,
        status: "open",
        original: {
          payload: old.payload || null,
          payloadHash: old.payloadHash || "",
          submittedBy: old.submittedBy || "",
          createdAt: old.createdAt || null
        },
        incoming: {
          payload, payloadHash, submittedBy: request.auth.uid,
          receivedAt: FieldValue.serverTimestamp()
        },
        createdAt: FieldValue.serverTimestamp()
      });
      return "conflict";
    });
    result[outcome === "accepted" ? "accepted" : outcome === "duplicate" ? "duplicates" : "conflicts"]++;
  }
  const terminalRef = companyRef.collection("syncTerminals").doc(terminalId);
  await terminalRef.set({
    companyId, terminalId, branchId, uid: request.auth.uid,
    status: "online", pendingCount: 0,
    lastUploadAt: FieldValue.serverTimestamp(), lastSeenAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  return result;
});

export const listPlatformSyncOverview = onCall(async (request) => {
  requirePlatformOwner(request);
  const [terminalsSnap, queueSnap, conflictsSnap] = await Promise.all([
    db.collectionGroup("syncTerminals").limit(500).get(),
    db.collectionGroup("syncQueue").limit(500).get(),
    db.collectionGroup("syncConflicts").limit(500).get()
  ]);
  const cutoff = Date.now() - 90000;
  const terminals = terminalsSnap.docs.map(docSnap => {
    const x = docSnap.data();
    const lastSeenAt = isoOrNull(x.lastSeenAt);
    return {
      id: docSnap.id, companyId: cleanText(x.companyId, 128),
      companyName: cleanText(x.companyName, 80), branchId: cleanText(x.branchId, 128),
      label: cleanText(x.label || "POS terminal", 80), device: cleanText(x.device, 120),
      page: cleanText(x.page, 40), status: lastSeenAt && Date.parse(lastSeenAt) >= cutoff ? "online" : "offline",
      pendingCount: Number(x.pendingCount || 0), lastSeenAt,
      lastUploadAt: isoOrNull(x.lastUploadAt)
    };
  });
  const queue = queueSnap.docs.map(docSnap => {
    const x = docSnap.data();
    return {
      id: docSnap.id, companyId: cleanText(x.companyId, 128),
      branchId: cleanText(x.branchId, 128), terminalId: cleanText(x.terminalId, 120),
      entityType: cleanText(x.entityType, 30), entityId: cleanText(x.entityId, 128),
      status: cleanText(x.status, 30), createdAt: isoOrNull(x.createdAt)
    };
  });
  const conflicts = conflictsSnap.docs.map(docSnap => {
    const x = docSnap.data();
    return {
      id: docSnap.id, companyId: cleanText(x.companyId, 128),
      branchId: cleanText(x.branchId, 128), terminalId: cleanText(x.terminalId, 120),
      operationId: cleanText(x.operationId, 120), entityType: cleanText(x.entityType, 30),
      entityId: cleanText(x.entityId, 128), status: cleanText(x.status, 20),
      createdAt: isoOrNull(x.createdAt)
    };
  });
  return { terminals, queue, conflicts, sampledAt: new Date().toISOString() };
});

export const markSyncConflictReviewed = onCall(async (request) => {
  requirePlatformOwner(request);
  const companyId = cleanText(request.data?.companyId, 128);
  const conflictId = cleanText(request.data?.conflictId, 128);
  if (!companyId || !conflictId) throw new HttpsError("invalid-argument", "Company and conflict IDs are required.");
  const ref = db.collection("companies").doc(companyId).collection("syncConflicts").doc(conflictId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Sync conflict not found.");
  await ref.update({
    status: "reviewed", reviewedBy: request.auth.uid,
    reviewedAt: FieldValue.serverTimestamp()
  });
  await db.collection("platformAuditLogs").add({
    action: "sync.conflict_reviewed", companyId, conflictId,
    actorUid: request.auth.uid, createdAt: FieldValue.serverTimestamp()
  });
  return { status: "reviewed" };
});


// -----------------------------------------------------------------------------
// CUSTOMER MESSAGING — automatic SMS + WhatsApp for consented customers.
// Provider credentials are Firebase Secret Manager secrets, never browser code.
// -----------------------------------------------------------------------------
const AT_USERNAME = defineSecret("AT_USERNAME");
const AT_API_KEY = defineSecret("AT_API_KEY");
const WHATSAPP_ACCESS_TOKEN = defineSecret("WHATSAPP_ACCESS_TOKEN");
const WHATSAPP_PHONE_NUMBER_ID = defineSecret("WHATSAPP_PHONE_NUMBER_ID");

const MESSAGING_SETTINGS = "systemSettings/customerMessaging";
const MESSAGE_EVENTS = {
  sale: "Purchase receipt",
  saving: "Savings deposit confirmation",
  withdrawal: "Savings withdrawal confirmation",
  debt: "Credit account update",
  debtPayment: "Debt payment confirmation"
};

function moneyKES(value) {
  return "KSh " + Number(value || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function customerMessageText({ customerName, eventLabel, amount, businessName, reference }) {
  const name = customerName || "Customer";
  const ref = reference ? " Ref: " + reference + "." : "";
  return `Hello ${name}, ${eventLabel} at ${businessName || "MABROUK TRADER'S"}. Amount: ${moneyKES(amount)}.${ref} Thank you.`;
}

async function findMessagingCustomer({ phone, customerName }) {
  const normalized = normalizeKenyanPhone(phone);
  if (normalized) {
    const variants = [normalized, normalized.slice(1), "0" + normalized.slice(4)];
    for (const candidate of variants) {
      const snap = await db.collection("customers").where("phone", "==", candidate).limit(1).get();
      if (!snap.empty) return { id: snap.docs[0].id, ...snap.docs[0].data() };
    }
  }
  if (customerName) {
    const snap = await db.collection("customers").where("name", "==", String(customerName).trim()).limit(1).get();
    if (!snap.empty) return { id: snap.docs[0].id, ...snap.docs[0].data() };
  }
  return null;
}

async function sendAfricaTalkingSms(phone, message, settings) {
  const username = AT_USERNAME.value();
  const apiKey = AT_API_KEY.value();
  if (!username || !apiKey) throw new Error("Africa's Talking SMS credentials are not configured.");
  const body = new URLSearchParams({ username, to: phone, message });
  if (settings.smsSenderId) body.set("from", settings.smsSenderId);
  const response = await fetch("https://api.africastalking.com/version1/messaging", {
    method: "POST",
    headers: { apiKey, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.SMSMessageData?.Recipients?.some(x => Number(x.statusCode) !== 101)) {
    throw new Error(result.SMSMessageData?.Message || result.errorMessage || "Africa's Talking rejected the SMS request.");
  }
  return result;
}

async function sendWhatsAppTemplate(phone, { customerName, eventLabel, amount }, settings) {
  const token = WHATSAPP_ACCESS_TOKEN.value();
  const phoneNumberId = WHATSAPP_PHONE_NUMBER_ID.value();
  if (!token || !phoneNumberId) throw new Error("WhatsApp Cloud API credentials are not configured.");
  if (!settings.whatsappTemplateName) throw new Error("Set an approved WhatsApp template name first.");
  const apiVersion = /^v\d+\.\d+$/.test(settings.whatsappApiVersion || "") ? settings.whatsappApiVersion : "v26.0";
  const response = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: phone.replace(/^\+/, ""),
      type: "template",
      template: {
        name: settings.whatsappTemplateName,
        language: { code: settings.whatsappLanguage || "en" },
        components: [{ type: "body", parameters: [
          { type: "text", text: String(customerName || "Customer").slice(0, 80) },
          { type: "text", text: String(eventLabel).slice(0, 100) },
          { type: "text", text: moneyKES(amount) }
        ] }]
      }
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error?.message || "WhatsApp Cloud API rejected the message.");
  return result;
}

async function dispatchCustomerEvent({ eventType, eventId, customerName, phone, amount, reference }) {
  const settingsSnap = await db.doc(MESSAGING_SETTINGS).get();
  const settings = settingsSnap.exists ? settingsSnap.data() : {};
  if (settings.automaticEnabled !== true || settings.events?.[eventType] !== true) return;
  const customer = await findMessagingCustomer({ phone, customerName });
  if (!customer) return;
  const normalizedPhone = normalizeKenyanPhone(phone || customer.phone);
  if (!normalizedPhone) return;
  const channels = [];
  if (settings.smsEnabled === true && customer.smsConsent === true) channels.push("sms");
  if (settings.whatsappEnabled === true && customer.whatsappConsent === true) channels.push("whatsapp");
  if (!channels.length) return;

  const logRef = db.collection("messageLogs").doc(eventType + "_" + eventId);
  const alreadyStarted = await db.runTransaction(async tx => {
    const existing = await tx.get(logRef);
    if (existing.exists) return true;
    tx.create(logRef, {
      eventType, eventId, customerId: customer.id || "",
      customerName: String(customer.name || customerName || "Customer").slice(0, 100),
      phone: normalizedPhone, channels, status: "sending",
      createdAt: FieldValue.serverTimestamp()
    });
    return false;
  });
  if (alreadyStarted) return;

  const eventLabel = MESSAGE_EVENTS[eventType] || "Account update";
  const message = customerMessageText({
    customerName: customer.name || customerName,
    eventLabel, amount, reference,
    businessName: settings.businessName || "MABROUK TRADER'S"
  });
  const results = {};
  for (const channel of channels) {
    try {
      if (channel === "sms") {
        results.sms = await sendAfricaTalkingSms(normalizedPhone, message, settings);
      } else {
        results.whatsapp = await sendWhatsAppTemplate(normalizedPhone, {
          customerName: customer.name || customerName, eventLabel, amount
        }, settings);
      }
    } catch (error) {
      results[channel] = { error: String(error?.message || error).slice(0, 500) };
    }
  }
  const successful = channels.filter(channel => !results[channel]?.error);
  const failed = channels.filter(channel => results[channel]?.error);
  await logRef.set({
    status: successful.length && !failed.length ? "sent" : successful.length ? "partial" : "failed",
    results, completedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
}

export const sendAutomaticSaleMessage = onDocumentCreated({
  document: "sales/{saleId}",
  secrets: [AT_USERNAME, AT_API_KEY, WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID]
}, async event => {
  const sale = event.data?.data();
  if (!sale || sale.status === "CANCELLED" || sale.status === "VOID") return;
  await dispatchCustomerEvent({
    eventType: "sale", eventId: event.params.saleId,
    customerName: sale.customerName, phone: sale.mobile || sale.mpesaPhone,
    amount: sale.total, reference: sale.id || event.params.saleId
  });
});

export const sendAutomaticSavingsMessage = onDocumentCreated({
  document: "savings/{savingId}",
  secrets: [AT_USERNAME, AT_API_KEY, WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID]
}, async event => {
  const saving = event.data?.data();
  if (!saving || String(saving.status || "ACTIVE").toUpperCase() !== "ACTIVE") return;
  await dispatchCustomerEvent({
    eventType: "saving", eventId: event.params.savingId,
    customerName: saving.customerName, phone: saving.phone || saving.mobile,
    amount: saving.amount, reference: saving.reference || event.params.savingId
  });
});

export const sendAutomaticWithdrawalMessage = onDocumentUpdated({
  document: "savings/{savingId}",
  secrets: [AT_USERNAME, AT_API_KEY, WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID]
}, async event => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after || String(before.status || "ACTIVE").toUpperCase() === "WITHDRAWN" ||
      String(after.status || "").toUpperCase() !== "WITHDRAWN") return;
  await dispatchCustomerEvent({
    eventType: "withdrawal", eventId: event.params.savingId + "_withdrawal",
    customerName: after.customerName, phone: after.phone || after.mobile,
    amount: after.amount, reference: after.reference || event.params.savingId
  });
});

export const sendAutomaticCreditMessage = onDocumentCreated({
  document: "debts/{debtId}",
  secrets: [AT_USERNAME, AT_API_KEY, WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID]
}, async event => {
  const debt = event.data?.data();
  if (!debt || Number(debt.balance ?? debt.amount ?? 0) <= 0) return;
  await dispatchCustomerEvent({
    eventType: "debt", eventId: event.params.debtId,
    customerName: debt.customerName, phone: debt.mobile || debt.phone,
    amount: debt.balance ?? debt.amount, reference: debt.id || event.params.debtId
  });
});

export const sendAutomaticDebtPaymentMessage = onDocumentUpdated({
  document: "debts/{debtId}",
  secrets: [AT_USERNAME, AT_API_KEY, WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID]
}, async event => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after || Number(after.paid || 0) <= Number(before.paid || 0)) return;
  const difference = Number(after.paid || 0) - Number(before.paid || 0);
  await dispatchCustomerEvent({
    eventType: "debtPayment", eventId: event.params.debtId + "_paid_" + String(after.paid),
    customerName: after.customerName, phone: after.mobile || after.phone,
    amount: difference, reference: after.id || event.params.debtId
  });
});

export const getCustomerMessagingSettings = onCall(async request => {
  requirePlatformOwner(request);
  const snap = await db.doc(MESSAGING_SETTINGS).get();
  const x = snap.exists ? snap.data() : {};
  return {
    automaticEnabled: x.automaticEnabled === true,
    smsEnabled: x.smsEnabled === true,
    whatsappEnabled: x.whatsappEnabled === true,
    smsSenderId: cleanText(x.smsSenderId, 20),
    whatsappTemplateName: cleanText(x.whatsappTemplateName, 100),
    whatsappLanguage: cleanText(x.whatsappLanguage || "en", 20),
    whatsappApiVersion: cleanText(x.whatsappApiVersion || "v26.0", 20),
    businessName: cleanText(x.businessName || "MABROUK TRADER'S", 100),
    events: x.events || { sale: true, saving: true, withdrawal: true, debt: true, debtPayment: true }
  };
});

export const saveCustomerMessagingSettings = onCall(async request => {
  requirePlatformOwner(request);
  const input = request.data || {};
  const events = {};
  for (const key of Object.keys(MESSAGE_EVENTS)) events[key] = input.events?.[key] === true;
  const smsSenderId = cleanText(input.smsSenderId, 20);
  const whatsappTemplateName = cleanText(input.whatsappTemplateName, 100);
  const whatsappLanguage = cleanText(input.whatsappLanguage || "en", 20);
  const whatsappApiVersion = cleanText(input.whatsappApiVersion || "v26.0", 20);
  if (!/^v\d+\.\d+$/.test(whatsappApiVersion)) throw new HttpsError("invalid-argument", "WhatsApp API version must look like v26.0.");
  const businessName = cleanText(input.businessName || "MABROUK TRADER'S", 100);
  if (smsSenderId && !/^[A-Za-z0-9 ]{3,20}$/.test(smsSenderId)) {
    throw new HttpsError("invalid-argument", "SMS sender ID must be 3–20 letters or numbers.");
  }
  if (whatsappTemplateName && !/^[a-z0-9_]{3,100}$/.test(whatsappTemplateName)) {
    throw new HttpsError("invalid-argument", "WhatsApp template name must use lowercase letters, numbers and underscores.");
  }
  await db.doc(MESSAGING_SETTINGS).set({
    automaticEnabled: input.automaticEnabled === true,
    smsEnabled: input.smsEnabled === true,
    whatsappEnabled: input.whatsappEnabled === true,
    smsSenderId, whatsappTemplateName, whatsappLanguage, whatsappApiVersion, businessName, events,
    updatedBy: request.auth.uid, updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  await db.collection("platformAuditLogs").add({
    action: "customer_messaging.settings_updated",
    actorUid: request.auth.uid, createdAt: FieldValue.serverTimestamp()
  });
  return { saved: true };
});

export const listCustomerMessageLogs = onCall(async request => {
  requirePlatformOwner(request);
  const snap = await db.collection("messageLogs").orderBy("createdAt", "desc").limit(100).get();
  return { messages: snap.docs.map(d => {
    const x = d.data();
    return {
      id: d.id, eventType: x.eventType || "", customerName: x.customerName || "",
      phone: x.phone || "", channels: x.channels || [], status: x.status || "unknown",
      createdAt: x.createdAt?.toDate?.()?.toISOString?.() || null,
      results: x.results || {}
    };
  }) };
});
