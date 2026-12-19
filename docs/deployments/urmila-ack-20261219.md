# Urmila upload acknowledgement fix — 19 December 2026

Live code: `f57dfd56bd53bc9824a0aa5a215d767cc75e5095`, group **2396**,
receiver `https://addon.nandico.in/outbox`, service `nandico-addon.service`.

The user's already-open Postman `POST /api/v1/mark-uploaded` response showed
HTTP 200 and `{"status":"success","data":"Marked as Uploaded"}`. The previous
adapter recognized boolean success fields or empty 2xx, so this valid upload
response shape led to `URMILA_ACK_UNKNOWN`. The original production response
body was not retained; the Postman observation establishes the missing supported
shape, without proving the original job received an identical body.

The Urmila provider now accepts `status:"success"` for `mark_uploaded` only.
Explicit rejection fields retain precedence. Report acknowledgement policy,
ZIP mapping, endpoints, credentials, authentication, job snapshots, retry rules
and all other centers remain unchanged. Both v3 and desktop JSON upload
assertions and the synthetic HTTP stand-in match the observed response.

The inspected Postman request used a placeholder `yourserver.com` ZIP URL.
API acknowledgement alone does not establish ZIP availability, hospital
persistence or clinical release. No additional live hospital request was sent
while inspecting Postman, testing or deploying this change.

## Validation

Synthetic local runs all passed:

| Suite | Passed | HTTP events |
| --- | ---: | ---: |
| `npm test` | 52, with eight simulation gates skipped | — |
| `npm run test:hims` | 14 | 44 |
| `npm run test:msgclub` | 9 | 33 |
| `npm run test:jeevandan` | 12 | 53 |
| `npm run test:urmila` | 13 | 88 |

Coverage includes the observed upload success, conflicting rejection fields,
unknown/error acknowledgements, unchanged report behavior, empty/boolean ACKs,
real worker/datastore outcomes and both saved collection formats.

Production code, private environment and datastore backup:

`/var/backups/nandico-addon/urmila-ack-20261219T160158Z/`

It includes the code archive, protected private environment, integrity-checked
online SQLite backup and a second backup after graceful shutdown. No private
environment key was changed. The existing 40 source/documentation files outside
the two changed Urmila source files retained their hashes. All seven release
files matched the committed manifest. Full configuration hashes and provider
readiness matched for Urmila 2396, KRJ 27919 and Ramsnehi 48991.

After restart health returned 200. Public GET `/outbox` returned 405;
unauthenticated POST returned 401. Correctly signed malformed envelopes returned
400 / `INVALID_EVENT` for all three active groups, creating no events or jobs.
All **7,966 existing events and 7,957 existing jobs** matched the stopped-service
backup in full; row counts stayed unchanged and SQLite integrity was `ok`.
Other centers' work accepted since the original deployment was retained.

Earlier Urmila upload job **7956** remains `needs_review`, attempts **1**, error
`URMILA_ACK_UNKNOWN`. It was neither resent nor reclassified. A fresh designated
PACS upload can test the new acknowledgement handling; inspect the resulting
job and hospital order to confirm business acceptance. Do not use the old
review job as an automatic retry target.

Deployment evidence is in `/opt/nandico-addon/URMILA_ACK_DEPLOYMENT.json` and
`/root/urmila-ack-f57dfd5/activation-result.json`; `REVISION` and `RELEASE.json`
identify the live code. Rollback restores code only and retains the current
SQLite datastore and newly accepted work.

The updated hospital collection is also saved on Desktop in
`Urmila Hospital Integration/Urmila_radiology.postman_collection.json`; re-import
it to update saved upload assertions. Existing Postman tabs were not sent or
edited. Default write guards remain disabled until the user chooses to test.
