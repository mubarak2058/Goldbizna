# MABROUK TRADER'S — Multi-Company Rollout

## Current deployment state

The existing MABROUK TRADER'S POS remains the legacy workspace. Its root-level sales, inventory, customer, debt and savings collections have not been moved, deleted or rewritten.

The Master Control Room is a GitHub Pages client. Trusted company administration is performed by Firebase Cloud Functions. Firestore Security Rules protect the new company-scoped paths.

The latest source changes are committed to `Main`, but the Firebase deployment is **not confirmed live**. The latest GitHub Actions preflight reports that the repository secret `FIREBASE_SERVICE_ACCOUNT_GOLDBIZNA` is not valid JSON. The JavaScript syntax check passed; Google authentication and Firebase deployment were skipped. Fix the secret before treating backend changes as live.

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

The secret must contain the **complete service-account JSON text**, not a ZIP, binary file contents, a partial key, or a file path. Its `project_id` must be `goldbizna`, and it must include `client_email` and `private_key`. Use a dedicated service account with the required deployment IAM permissions. Never commit or paste the JSON key into chat or source code.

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

1. Correct the GitHub Actions service-account secret and confirm the combined Functions + Firestore rules workflow succeeds.
2. Confirm the configured platform-owner UID against the real Firebase Auth account.
3. Test invitation creation, password setup, email verification, acceptance and permission retention with a test account.
4. Test each role against read/create/update/delete on a disposable test company.
5. Test that one test company cannot read or write another company's tenant-scoped records.
6. Audit every legacy POS page and map it to a company ID before migrating root-level data.
7. Configure and test Firebase App Check; it is not currently enforced by the callable declarations.
8. Configure scheduled Firestore exports to Cloud Storage, set an appropriate retention policy, and test restoration. The manual archive page alone does not guarantee ten-year retention.
9. Complete offline queue apply logic and conflict resolution before enabling live offline sales.

Do not advertise full multi-company isolation, automatic email delivery, automatic ten-year backup or live offline checkout as complete until the corresponding tests and deployment are verified.
