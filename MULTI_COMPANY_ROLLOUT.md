# MABROUK TRADER'S — Multi-Company Rollout

## Current deployment state (verified 2026-12-20)

The existing MABROUK TRADER'S POS remains the legacy workspace. Its root-level sales, inventory, customer, debt and savings collections have not been moved, deleted or rewritten.

The GitHub Pages site and the Firestore Security Rules are deployed successfully:
- GitHub Pages build and deployment succeeded on 2026-12-20 (workflow run 736).
- The dedicated Firestore Rules workflow succeeded on 2026-12-20 (run 5). The earlier HTTP 403 rules-deployment blocker is resolved.
- The current `firestore.rules` file is the deployed rules source. Its owner-only company registry write permissions allow the verified platform owner to create, update and manage company profile documents.

**Cloud Functions are not deployed.** The latest backend workflow on 2026-12-20 passed JavaScript syntax checks, regression tests, service-account JSON validation, Google authentication and dependency installation. The final deployment step failed because Firebase project `goldbizna` is on the Spark / no-billing plan and Google requires the Blaze plan to enable Artifact Registry for Cloud Functions deployment. This is a Firebase plan restriction, not a GitHub secret-format or IAM authentication failure.

Do not enable Blaze automatically. The owner-only Control Room can now use Firestore directly for company registration, workspace/branding updates and company status changes when the callable backend is unavailable. These direct Firestore changes do not create platform audit-log entries. Staff provisioning and invitations, room management, audit logs, live presence, M-Pesa duplicate alerts, and platform-wide sync monitoring still depend on Cloud Functions and remain unavailable until a backend deployment path is approved.

The backend workflow now runs syntax and regression checks on pushes, while Cloud Functions deployment is an explicit manual option. Leave its deployment input unchecked while the project remains on Spark / no-billing.

## Development branch update (2026-12-20 — not deployed)

The open development PR `#8` adds the following shared-data behavior while retaining the legacy root collections:

- POS sales and stock deductions are atomic Firestore transactions; credit sales also create a debt ledger entry.
- POS summary cards listen for live cloud sales and debt changes.
- Inventory edits use transactions against the latest product document.
- Customers, company-filtered sales, savings and savings customers use Firestore realtime listeners.
- Debt payments update the current debt balance and write a payment-history record in one transaction.
- Company workspace navigation carries the selected company ID and the Control Room exposes Customers, Debts and Savings workspace links.

These are application-level sync improvements only. Root collections such as `sales`, `inventory`, `customers`, `debts`, `debtPayments` and `savings` are still covered by legacy authenticated-user rules. A URL company ID and client-side query filter do not provide authorization or tenant isolation. Keep this PR unmerged until it has been tested with two or more real staff accounts and a disposable company. Full tenant isolation still requires moving records to `companies/{companyId}/...`, updating every page, backing up/restoring data, and deploying/test-driving restrictive rules.

## Tenant data model

- `companies/{companyId}`: company profile, lifecycle status, currency and branding.
- `companyMemberships/{membershipId}`: user/company membership, role, permissions and invitation state.
- `companies/{companyId}/inventory/{itemId}`
- `companies/{companyId}/sales/{saleId}`
- `companies/{companyId}/customers/{customerId}`
- `companies/{companyId}/settings/{settingId}`
- `platformAuditLogs/{eventId}`: owner and membership audit events.

New company-scoped records are permission-checked by module and action (view, add, edit, delete). The role defaults are company_admin (all), manager (view/add/edit), staff (view/add), and viewer (view only). Explicit custom permissions take precedence. Invitation acceptance copies the approved permission map into the active UID-based membership record.

## Owner trust boundary

The current callable backend checks the platform owner against the configured Firebase Auth UID constant in `functions/index.js`. Verify that value against the actual owner account before deployment. Never accept a browser-supplied UID, role or permission as proof of authority. A future migration to a server-managed custom claim is recommended, but is not yet implemented in this backend.

## Legacy compatibility and security boundary

The root-level legacy collections used by the existing POS remain authenticated-user accessible to avoid unexpectedly locking out the current single-company workflows. This is a deliberate compatibility exception, **not company isolation**. Do not store separate companies' confidential data in those root collections.

New company-scoped collections under `companies/{companyId}/...` are restricted by active membership and module permissions. Memberships, audit logs, staff presence and M-Pesa registry/alerts are server-managed through callable functions.

Do not remove the legacy exception or bulk-move old records until every page is tenant-aware, a verified backup exists, a restore test succeeds, and cross-company access tests pass.

## Invitation flow

The platform owner creates a company and invites a user from the Control Room. The trusted function provisions or finds the Firebase Authentication account, creates password-setup and (when needed) email-verification links, and stores a pending membership with role defaults. The Control Room displays the links for the owner to share securely; automatic email delivery is not configured by this flow.

A company must be active before the invited user can accept. The invitee signs in with the exact verified email address, enters the company ID on `accept-company.html`, and accepts the invitation. The resulting active membership retains the approved permissions.

## Deployment

The single backend workflow is `.github/workflows/deploy-firebase-functions.yml`. It:
1. Checks out the repository and sets up Node.js 20.
2. Runs `node --check functions/index.js`.
3. Validates the `FIREBASE_SERVICE_ACCOUNT_GOLDBIZNA` repository secret.
4. Authenticates to Google Cloud.
5. Installs Firebase CLI and function dependencies.
6. Deploys Cloud Functions and Firestore rules to project `goldbizna`.

The repository secret must contain the **complete service-account JSON text**, not a ZIP, binary file contents, a partial key, or a file path. Its `project_id` must be `goldbizna`, and it must include `client_email` and `private_key`. The 2026-12-06 workflow already passed this secret validation and authenticated successfully; the current blockers are project plan and IAM permissions, not JSON formatting. Never commit or paste the JSON key into chat or source code.

The separate rules workflow needs the deployment service account to have `Firebase Rules Admin` (`roles/firebaserules.admin`) for the rules test/deploy API. Alternatively, sign in as a project administrator and publish `firestore.rules` directly in Firebase Console under **Firestore Database → Rules**. The rules file's `platformOwner()` check is what permits the signed-in platform owner to create and read top-level company registry documents. Do not loosen this to all authenticated users.

GitHub Actions run history: https://github.com/mubarak2058/Goldbizna/actions

## Included monitoring and recovery

- `control-room.html`: company registry, invitations, membership roles/permissions, rooms, audit activity, live presence and duplicate M-Pesa alerts.
- `sync-center.html`: owner-only view of terminals, queued operations and conflicts. Its owner UID now matches the backend owner UID.
- `tenant-sync.js`: IndexedDB queue foundation for company-aware pages.
- `controllers/health-watchdog.js`: responsiveness and browser-health warnings with Lite Mode and safe reload; it does not clear business data.
- `emergency-recovery.html`: separate recovery tools for cache/service-worker issues.
- `records-vault.html`: manual JSON export of readable legacy collections; it is not an automated ten-year backup service.

Offline sync currently receives and monitors queued operations. It does not yet apply queued sales or stock changes to live records. Do not use it as a live offline checkout workflow until validated apply logic, idempotency, role checks and end-to-end tests are completed.

## Remaining production checks

1. Publish the current `firestore.rules` in Firebase Console, or grant the dedicated GitHub deployment service account `roles/firebaserules.admin` and rerun the Firestore Rules workflow. Do not broaden the rules to all signed-in users.
2. Confirm the configured platform-owner UID against the real Firebase Auth account.
3. Test direct company creation with a disposable company. Confirm the company appears under `companies/{companyId}` with `status: "pending"` and the exact owner UID as `createdBy`.
4. While keeping Spark/no-billing, treat Auth provisioning, staff invitations, rooms, audit logs, live presence, M-Pesa alerts and sync administration as unavailable. Do not report them healthy until an approved backend exists.
5. If Cloud Functions are later approved, deliberately link a billing account (Blaze), review pricing and set budget alerts before rerunning the deploy workflow.
6. Test invitation creation, password setup, email verification, acceptance and permission retention with a test account after the backend is deployed.
7. Test each role against read/create/update/delete on a disposable test company.
8. Test that one test company cannot read or write another company's tenant-scoped records.
9. Audit every legacy POS page and map it to a company ID before migrating root-level data.
10. Configure and test Firebase App Check; it is not currently enforced by the callable declarations.
11. Configure scheduled Firestore exports to Cloud Storage, set an appropriate retention policy, and test restoration. The manual archive page alone does not guarantee ten-year retention.
12. Complete offline queue apply logic and conflict resolution before enabling live offline sales.

Do not advertise full multi-company isolation, automatic email delivery, automatic ten-year backup or live offline checkout as complete until the corresponding tests and deployment are verified.
