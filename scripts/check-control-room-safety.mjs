import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const control = read("control-room.html");
const rules = read("firestore.rules");
const backend = read("functions/index.js");
const staffBackend = read("functions/company-users.js");
const usersPage = read("users.html");
const loginPage = read("login.html");
const navigation = read("app-nav.js");

const checks = [
  ["Control Room has a fixed platform-owner identity check", control.includes('const PLATFORM_OWNER_UID="nJWEZWpWwNSeGyTUymh1e2uyhes1"') && control.includes("if(user.uid!==PLATFORM_OWNER_UID)")],
  ["Company creation requires verified owner action", control.includes('requireOwnerAction("Creating a pending company")')],
  ["Free-plan company creation remains pending until approved", /status:\s*"pending"[\s\S]{0,100}plan:\s*"free"/.test(control)],
  ["Company admin invitation is honestly marked as backend-pending", control.includes('status:"awaiting_server_invitation"')],
  ["Company creation confirms Firestore write before showing success", control.includes("if(!saveConfirmed||!companyId)throw new Error")],
  ["Company form preserves entered data after a failed save", control.includes("Your form has been kept. No company was marked as saved.")],
  ["Workspace fallback is restricted to the platform owner", control.includes('auth.currentUser?.uid!==PLATFORM_OWNER_UID')],
  ["Company invitation is a trusted server callable", backend.includes("exports.createCompanyInvitation") || backend.includes("createCompanyInvitation = onCall")],
  ["Legacy records are not silently migrated by Control Room", control.includes("Existing POS records are not moved or deleted.")],
  ["Firestore rules retain signed-in access for legacy POS collections during migration", /match \/inventory\/\{productId\}[\s\S]{0,180}allow read, create, update, delete: if signedIn\(\);/.test(rules) && rules.includes("sales") && rules.includes("customers")],
  ["Invitation creation is restricted to the platform owner", /createCompanyInvitation = onCall\(async \(request\) => \{\s*requirePlatformOwner\(request\)/.test(backend)],
  ["Invitation acceptance requires a verified matching email", backend.includes("request.auth.token.email_verified !== true") && backend.includes("inviteSnap.data().email !== email")],
  ["Invitation acceptance requires the company to be active", backend.includes('companySnap.data().status !== "active"')],
  ["Accepted membership preserves owner-approved module permissions", backend.includes("permissions: inviteSnap.data().permissions || defaultModulePermissions")],
  ["Company staff callables are exported for workspace management", ["listMyCompanyWorkspaces", "listCompanyStaff", "inviteCompanyStaff", "updateCompanyStaff"].every(name => staffBackend.includes("export const " + name))],
  ["Staff invitations require an active company and a verified email before acceptance", staffBackend.includes('company.data().status !== "active"') && backend.includes("request.auth.token.email_verified !== true")],
  ["Invitation documents remain separate from UID-based memberships", staffBackend.includes('doc(email + "_" + companyId)') && staffBackend.includes('doc(user.uid + "_" + companyId)')],
  ["Company administrators cannot promote or edit another company administrator", staffBackend.includes('!access.owner && role === "company_admin"') && staffBackend.includes('!access.owner && target.data().role === "company_admin"')],
  ["Pending invitations cannot be activated without acceptance", staffBackend.includes('target.data().status === "invitation_pending" && status === "active"') && backend.includes('targetSnap.data().status === "invitation_pending" && status === "active"')],
  ["Users page exposes module-level permission controls", usersPage.includes("makePermissions") && usersPage.includes("Save role & permissions")],
  ["Employee login completes verified invitation acceptance", loginPage.includes("acceptCompanyInvitation") && loginPage.includes("user.emailVerified")],
  ["Company workspace context is carried through navigation", navigation.includes("activeCompanyId") && loginPage.includes("mt_active_company_v1:")],
];

let failed = 0;
for (const [label, passed] of checks) {
  console.log(`${passed ? "PASS" : "FAIL"} · ${label}`);
  if (!passed) failed++;
}
console.log(`\nControl Room safety checks: ${checks.length - failed}/${checks.length} passed.`);
if (failed) process.exit(1);
