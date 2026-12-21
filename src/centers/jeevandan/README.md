# Jeevandan Hospital HIMS

Source: **Nandico Radiology API Technical Documentation.pdf**, Jeevandan Hospital
IT Team, v1.0, 29 November 2026, Integration Review / UAT. The supplied four-page
PDF ends at section 6.5, supported file format PDF. It contains a credential;
keep the original and its token outside Git and exported collections.

## Contract and mapping

| Operation | Request | PACS mapping |
| --- | --- | --- |
| Fetch worklist | `GET /worklist?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&modality=CT` | Preserve each returned `orderId` as the accession / `payload.originReferenceId` |
| Study upload | `POST /orders/mark-uploaded`, JSON `{orderId, shareLink}` | `STUDY_UPLOADED`: `originReferenceId` and HTTPS `payload.shareLink` unchanged |
| Report | `POST /send-report`, multipart `orderId` text and `multipartFile` PDF | `SIGNOFF`: `originReferenceId`; download `payload.reportPdfLink` and send its bytes |

Base URL: `https://api.jeevandanhealth.org/api/v1`. Every hospital API call uses
`Authorization: Bearer <token>`. Worklist dates are inclusive, in Asia/Kolkata.
The documented modality candidates are CT, MRI/MR, XR and US; actual supported
codes need UAT confirmation. The provider's `fetchWorklist()` method and
`npm run fetch:jeevandan` retrieve worklist rows; the add-on handles PACS
upload/sign-off events. No automatic worklist polling or DICOM listener is
installed by the Node add-on. The separate
[Windows DICOM worklist build kit](fetch%20worklist%20code/WINDOWS.md) now contains
the KRJ-style Python app, scanner-query mapping, Windows build and startup
controls. Build that app on Windows for the worklist PC; it is independent of
the localhost Node receiver.

Download [the complete worklist source ZIP](fetch.zip), extract its
`fetch worklist code` folder, and run `build-windows.ps1` on Windows. The kit
includes `main.py`, `utils/utils.py`, `config.txt`, pinned dependencies, local
DICOM/HTTP regressions and the same startup-control scripts as KRJ. It uses
AE `JEEVANDAN_MWL` and separate demo ports. The user confirmed the new hospital
order IDs fit within the 16-character accession limit; they are preserved
exactly, including leading zeros. No credentials are bundled in the ZIP.

Jeevandan sends a viewing URL in lower camelCase `shareLink`. KRJ retains its
separate PascalCase `OrderId` / `ZipFilePath` and `ftpPath` mapping. There is no
FTP-path fallback for Jeevandan. Orders remain strings without trimming or
normalization. The PDF's UUID is illustrative, not a designated test order.

## Configuration

The private local demo historically uses **2396**. On the production receiver,
**2396 now belongs to Urmila** and must remain unchanged. Jeevandan production
activation requires a separately confirmed, unique group. It remains inactive
when `HIMS_JEEVANDAN_GROUP_ID` is unset/blank, and collisions fail at startup.
KRJ remains group 27919 and Ramsnehi remains group 48991. Do not change an
existing center's group to make Jeevandan fit.

The [3 December local startup record](../../../docs/deployments/jeevandan-local-20261203.md)
documents the running localhost demo, backups and checks. It uses a separate
`data/jeevandan-demo` datastore. To inspect this instance's jobs, run
`DATA_DIR=./data/jeevandan-demo npm run jobs -- list`.

```dotenv
HIMS_JEEVANDAN_GROUP_ID=
HIMS_JEEVANDAN_API_TOKEN=
HIMS_JEEVANDAN_REPORT_HOSTS=app.nandico.in
# HIMS_JEEVANDAN_MAX_PDF_BYTES=20971520
```

Put the hospital token in the private environment. Saved job configuration
contains its environment-variable reference only. Incoming PACS Basic/HMAC
credentials remain separate. Confirm the report download hostname with PACS
before activation; allow multiple explicit HTTPS hosts with a comma-separated
list. The 20 MiB PDF limit is a local default, not a vendor guarantee.

TLS verification remains enabled. PDF downloads reject redirects, unauthorized
hosts, non-PDF bytes and oversized responses. Bearer credentials are sent only
to the fixed hospital endpoints, never to the PACS PDF download host. The local
simulation override is restricted to `127.0.0.1` and rejected in production.

## Manual Postman testing

Import these files into Postman:

- [Hospital API collection](../../../examples/centers/jeevandan/radiology.postman_collection.json)
- [Environment template](../../../examples/centers/jeevandan/radiology.postman_environment.json)
- [Signed PACS outbox collection](../../../examples/centers/jeevandan/outbox.postman_collection.json)
- [PACS outbox environment](../../../examples/centers/jeevandan/outbox.postman_environment.json)

For direct hospital testing, the add-on does not need to be running. Group 2396
is used by the PACS receiver, not as a hospital worklist parameter or header.

1. In Postman, import the hospital API collection and environment template above.
   Select **Jeevandan Hospital — private values** as the active environment.
2. Set `baseUrl` to `https://api.jeevandanhealth.org/api/v1`, without a trailing
   slash. Set `apiToken` privately to the supplied token, without the `Bearer `
   prefix. Collection authorization adds the prefix. Leave requests inheriting
   authorization from the collection.
3. Set `startDate` and `endDate` to dates containing your designated test order,
   using `YYYY-MM-DD`. Set `modality`, for example `CT`. Open **Fetch worklist**
   and click **Send**. Expect HTTP 200 and rows in `orders` (the observed live
   response is `{orders: [...], count: ...}`); the PDF's plain array is also
   supported. An empty orders array means no matches. Copy
   the exact test investigation's `orderId` into the environment. It is never
   auto-selected for writes.
4. Set `shareLink` to that study's real HTTPS viewer URL and
   `allowLiveHimsWrite` to `true`. Open **Mark uploaded** and click **Send**.
   Its script builds `{orderId, shareLink}` from those variables. Expect HTTP
   200 and an empty body. Confirm the imaging link against that order in HIMS.
5. Open **Send report PDF**, then **Body → form-data**. Keep `orderId` as a text
   field with `{{orderId}}`. Keep `multipartFile` as a **File** field and select
   the local test PDF, or set `reportFile` to its accessible path. Do not add a
   manual Content-Type header; Postman generates its multipart boundary. Click
   **Send**, then confirm the PDF against that order in HIMS.
6. Reset `allowLiveHimsWrite=false`. Avoid sharing patient responses or an
   environment export containing credentials.

The report response contract is absent from the supplied PDF. For UAT, the
adapter and report assertions accept empty 2xx or explicit JSON `success:true`
or `IsSuccess:true`, with no explicit rejection fields. This policy follows
KRJ's acknowledgement handling and still needs hospital confirmation; it is not
a documented Jeevandan guarantee. The direct mark-uploaded assertion checks the
PDF's stricter empty-200 contract. HTTP acceptance does not establish persistence
or clinical release.

For testing through the add-on:

1. Add the Jeevandan configuration shown above to your existing private `.env`,
   with the hospital token and confirmed PACS report host. Keep existing Basic
   Auth, HMAC, KRJ and Ramsnehi settings. Set group 2396 for the demo.
2. From the repository directory run `npm start`. For a local service, check
   `GET http://127.0.0.1:3999/health` returns HTTP 200 with `status: "ok"`.
   Use separate data/log directories for an isolated test instance; do not
   start two workers on the same datastore.
3. Import the signed PACS collection and its separate outbox environment.
   Select **Jeevandan PACS outbox — demo 2396**. Set `addonBaseUrl` to the running
   receiver (for example `http://127.0.0.1:3999`), `groupId=2396`,
   `basicPassword` and `hmacSecret` to its incoming PACS credentials, and
   `orderId` to your controlled test order.
4. Set `shareLink` for **STUDY_UPLOADED**, and an actual downloadable
   `reportPdfLink` for **SIGNOFF**. Set `allowHimsSend=true`, then send one event
   at a time. Scripts generate fresh event IDs and HMAC signatures.
5. HTTP 200 acknowledges durable receipt. Run `npm run jobs -- list` and check
   the new group-2396 jobs for `accepted`; confirm the final order state in
   HIMS. Reset `allowHimsSend=false` when finished.

Neither collection embeds a real token or order. The two collections use
different URL variables (`baseUrl` for HIMS, `addonBaseUrl` for the receiver).
If a request is skipped, check the relevant allow switch, required variables
and Postman Console. The script now logs a clear skip reason without making an
HTTP request. `allowLiveHimsWrite=false` skips both direct POSTs. Mark-uploaded
also needs a real `shareLink`; report upload needs a file selected by the user.
HTTP 401 indicates authentication failure. A direct worklist 200 with `[]` or
`{orders: [], count: 0}` is a valid empty result, not a delivery failure.

## Fetch from code

With `HIMS_JEEVANDAN_API_TOKEN` configured privately, normal use fetches only
today in Asia/Kolkata. The required modality is supplied explicitly:

```bash
npm run fetch:jeevandan -- --modality CT
```

For custom-date testing, supply both dates:

```bash
npm run fetch:jeevandan -- --start-date 2026-12-01 --end-date 2026-12-01 --modality CT
```

The command outputs worklist JSON and preserves each vendor `orderId`. It does
not create upload/report jobs. Response validation follows the documented row
shape, bounds responses at 5 MiB, and rejects redirects. The size bound is local
policy. Treat command output as patient data when calling the real service.

## Delivery and verification

One job per envelope, independent of recipient count. Duplicate envelope IDs
do not resend; new upload and sign-off IDs create new jobs, including revised
reports. SIGNOFF can omit patient/customer-report details through this center's
explicit opt-in. Viewing-link notification events are filtered. Missing order,
share-link or report data stays durably recorded as `needs_review`. A failed
upload does not block an independent report job.

Known rate limits retry; uncertain write outcomes (timeouts, server errors,
unknown acknowledgements or interrupted jobs) require review. Report download
availability failures can retry before any hospital write. Authentication and
explicit business rejections fail without blind resending. Vendor duplicate
request handling and link replacement behavior still need controlled UAT.

```bash
npm test
npm run test:hims
npm run test:msgclub
npm run test:jeevandan
```

The last command starts a local Postman simulation and runs the real receiver,
SQLite, worker, Bearer JSON/multipart clients and both new collections using
synthetic records. No live hospital or WhatsApp writes are made. Its mock is
derived from the supplied PDF; it does not establish the real service's
authentication, persistence, modalities or report acknowledgement.

Before production deployment, confirm the production group and complete controlled UAT,
back up code/private environment/datastore, run all center regressions, and
verify health and safe ingress/configuration for every center after restart.
Historical events/jobs and saved routes must be preserved.

## Current release scope

The Node adapter preserves Jeevandan's Bearer credentials, `/orders/mark-uploaded`
JSON `{orderId, shareLink}`, and report text `orderId` plus actual `multipartFile`
PDF bytes. It validates event/action/provider pairing before HTTP. Upload and
report jobs remain independent and durably deduplicated by envelope ID.
Urmila-only acknowledgement flags are not accepted as Jeevandan proof of success.
Existing jobs, snapshots, provider IDs and authentication remain unchanged.

The Python scanner app now follows the MediMind/Urmila pattern, with today-only
normal operation and explicit `--test-date` / `--fetch-only` diagnostics. Its own
ports, AE title, executable, credentials and startup tasks remain separate.
The source kit is maintained in this repository and `fetch.zip`, without Desktop
code copies. Build a Windows EXE on Windows; verify display with the real scanner.

Both desktop Postman JSON exports and `radiology-v3` / `outbox-v3` collections
are maintained under `examples/centers/jeevandan/`, with private credentials blank
and write switches disabled. The signed collection targets the local demo by
default; do not send its demo group 2396 to the live Urmila receiver.
Production activation and live hospital acknowledgement/persistence remain
separate from the local synthetic regression results.
