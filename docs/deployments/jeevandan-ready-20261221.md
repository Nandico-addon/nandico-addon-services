# Jeevandan implementation ready — 21 December 2026

**Code and local verification complete; production activation pending a unique
Jeevandan PACS group.** The running production receiver still belongs to the
existing Urmila/KRJ/Ramsnehi release. No live configuration or service changed.

The four-page source is `Nandico Radiology API Technical Documentation.pdf`,
Jeevandan Hospital v1.0, 29 November 2026. Its credential is kept outside Git.

| Operation | Hospital contract | Mapping |
| --- | --- | --- |
| Worklist | GET `/worklist`, Bearer, ISO dates plus modality | Preserve `orderId`; today in Asia/Kolkata by default; explicit custom dates for tests |
| Upload | POST `/orders/mark-uploaded`, Bearer JSON | exact `originReferenceId` → `orderId`; HTTPS `shareLink` unchanged |
| Report | POST `/send-report`, Bearer multipart | exact `originReferenceId` → text `orderId`; downloaded PDF bytes → `multipartFile` |

The adapter enforces event/action/provider pairing before HTTP and keeps the
stable `jeevandan_hims` provider ID, independent upload/report jobs, envelope-ID
deduplication, historical configuration snapshots, Basic/HMAC ingress and
conservative review handling for uncertain writes. Urmila's observed success
flag is not treated as Jeevandan evidence. The PDF promises empty HTTP 200 for
mark-uploaded; report ACK semantics and clinical persistence remain unconfirmed.

The separate Python scanner app follows the requested MediMind/Urmila pattern.
Normal queries fetch today only; custom dates and immediate JSON diagnostics
are explicit CLI options. The source kit and `fetch.zip` are in
`src/centers/jeevandan/`; no Desktop code duplicate is created. Its ports, AE,
executable, token storage, logs and startup tasks are independent. A native
Windows build and scanner display must still be checked on Windows.

## Verification

All tests used synthetic local HTTP/DICOM peers, never live hospital orders:

| Suite | Passed | HTTP events |
| --- | ---: | ---: |
| `npm test` | 56, eight simulation gates skipped | — |
| `npm run test:hims` | 14 | 44 |
| `npm run test:msgclub` | 9 | 33 |
| `npm run test:urmila` | 14 | 94 |
| `npm run test:jeevandan` | 16 | 82 |
| Python `test_worklist.py` | 19 | local loopback HTTP/DICOM |

The same five Node suites also passed from an isolated staged Git release,
excluding unrelated unpublished workspace changes.

Both desktop JSON and v3 Postman collections executed their fetch/upload/report
and signed outbox contracts through the local stand-ins. Both v3 collections
and environment templates linted with zero errors/warnings. Write guards are
disabled and exported credentials remain blank. Metadata logs and snapshots
exclude real credentials and patient/report bodies by default.

All 4,414 protected existing-center/shared/private-environment file hashes
matched the pre-change workspace, including Urmila, KRJ and Ramsnehi. Existing
local demo credentials and group settings were retained. No historical event or
job was reset or resent; no datastore or live service was changed.

## Production configuration pending

A read-only server inspection confirmed service `nandico-addon.service` active,
code `f57dfd56bd53bc9824a0aa5a215d767cc75e5095`, Urmila group 2396, KRJ group
27919 and no Jeevandan module or configured Jeevandan group. Do not reuse the
live Urmila group. The root environment template leaves Jeevandan inactive.
The user's historical localhost group-2396 demo is a different receiver.

Before an authorized activation, obtain the distinct Jeevandan group, keep its
Bearer token private, confirm the PDF host, back up code/environment/datastore,
run required regressions, and verify health plus safe ingress/configuration for
all existing centers after restart. Preserve new work if rollback is needed;
never replace the live datastore with an older backup.
