import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const control = read("control-room.html");
const rules = read("firestore.rules");
const backend = read("functions/index.js");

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
];

let failed = 0;
for (const [label, passed] of checks) {
  console.log(`${passed ? "PASS" : "FAIL"} · ${label}`);
  if (!passed) failed++;
}
console.log(`\nControl Room safety checks: ${checks.length - failed}/${checks.length} passed.`);
if (failed) process.exit(1);
