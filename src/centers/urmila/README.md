# Urmila Hospital integration

Source: **API_Documentation.pdf**, Radiology Interface API Documentation v1,
two pages. The user confirmed on 14 December 2026 that the complete worklist
GET and multipart report POST both work. The user subsequently supplied the `/mark-uploaded` JSON cURL on 19 December
2026. No live hospital calls were made while building this integration. The source PDF stays outside the repository.

| Operation | Hospital request | Mapping |
| --- | --- | --- |
| Worklist | `GET /worklist?startDate=YYYY/MM/DD&endDate=YYYY/MM/DD` | Returned string `orderId` becomes PACS accession / `payload.originReferenceId` unchanged |
| Study upload | `POST /mark-uploaded`, JSON `{orderId, zipFilePath}` | `STUDY_UPLOADED`: exact `originReferenceId` → `orderId`, exact `payload.ftpPath` → `zipFilePath` |
| Report | `POST /send-report`, multipart/form-data | SIGNOFF `originReferenceId` becomes lowercase `orderid`; `reportPdfLink` is downloaded and its PDF bytes become `multipartFile` |

Base URL: `https://rdinterface.umhraipur.com/api/v1`. No authentication header
is present in the user's successful requests. Do not reuse another hospital's
Bearer token, API key or TLS exception. Incoming PACS Basic/HMAC authentication
is still mandatory and separate from hospital API authentication.

The mark-uploaded route is `/api/v1/mark-uploaded`, without Jeevandan's `/orders/`
segment. It uses lower camelCase JSON, unlike KRJ's PascalCase fields. `ftpPath`
is forwarded unchanged as the ZIP location; a viewer `shareLink` is never used
as a fallback. The sample hospital cURL shows an HTTPS ZIP URL; actual hospital
acceptance of the PACS ZIP location still needs a controlled test. No viewing-link
endpoint is supplied. Upload and SIGNOFF each create one independent job per
envelope, regardless of recipient count. Patient-less
SIGNOFF is allowed only through this center's explicit setting. Duplicate
envelope IDs do not resend, while revised sign-offs with new IDs get new jobs.
Missing order/report values remain recorded as `needs_review` jobs.

## Configuration and activation

The user assigned production group **3438** to Urmila, replacing the previous
production route on 2396. Group 2396 remains only in the independent localhost
Jeevandan demo; it is no longer configured for Urmila in production. A service
instance cannot register two centers on one group. This center is inactive when
`HIMS_URMILA_GROUP_ID` is unset or blank. The tests use synthetic group **900003**;
it is not a production default. Duplicate groups fail startup, including KRJ,
Jeevandan and Ramsnehi groups. Existing routes/settings and saved job snapshots
are preserved. Do not change the existing centers' environment values.

```dotenv
HIMS_URMILA_GROUP_ID=3438
HIMS_URMILA_REPORT_HOSTS=app.nandico.in
# HIMS_URMILA_MAX_PDF_BYTES=20971520
```

Use the explicit PACS HTTPS report hostname(s), comma-separated; the existing
PACS host for this deployment is `app.nandico.in`. The report URL must use an allowed HTTPS host
and port 443, without embedded credentials or a fragment. Downloads reject
redirects, non-PDF bytes and oversized bodies. The 20 MiB PDF and 5 MiB worklist
limits are local policies, not hospital guarantees. TLS verification stays on.
The separate loopback simulation override is rejected in production.

The user's already-received Postman upload response was inspected on 19 December
2026: HTTP 200 with `{"status":"success","data":"Marked as Uploaded"}`.
Upload jobs accept this `status:"success"` acknowledgement, while explicit
rejection fields take precedence. The inspected request used the placeholder
`yourserver.com` ZIP URL: API acknowledgement does not establish ZIP availability
or hospital persistence. No additional hospital request was sent to inspect it.

Report acknowledgements remain unspecified in the PDF. Existing provisional
policy accepts empty 2xx or JSON `success:true` / `IsSuccess:true` without
explicit rejection fields; the upload-only status flag does not change reports.
Unknown bodies, timeouts, oversized ACKs, interrupted jobs and server errors
require review rather than automatic resend. Explicit rejection/auth failures
fail; HTTP 429 retries through the existing worker. PDF availability failures
may retry before any hospital POST. Historical review jobs are not automatically
retried or reclassified when acknowledgement support changes.

## Worklist from code

Normal use fetches only the current hospital day in **Asia/Kolkata**. The day is
calculated on each invocation, independently of the computer/server timezone:

```bash
npm run fetch:urmila
```

For testing, supply both dates to override today's single-day query:

```bash
npm run fetch:urmila -- --start-date 2026/11/01 --end-date 2026/12/11
```

This explicitly invoked command retrieves patient data and writes JSON to its
standard output; it does not create delivery jobs or install polling/listeners.
Custom dates must both be real `YYYY/MM/DD` dates, with end on/after start;
a partial range is rejected before HTTP. Slashes are encoded as `%2F`. No
modality parameter is sent. The chosen hospital-day default is local policy;
the vendor's date inclusivity and timezone semantics remain unconfirmed.
This Node command is explicitly invoked; the separate Python scanner app is
described below. The adapter accepts arrays and up to three JSON string
wrappers, matching the encoded array visible in the user's existing Postman
response. Each row must have a nonempty string `orderId`. Optional vendor fields,
blank modalities, birth-date formats and leading zeros are retained unchanged.
No conversion from numeric IDs is attempted. The response schema and patient
MRN/scanner scheduling mapping still need hospital confirmation.

## Postman

Import the [hospital collection](../../../examples/centers/urmila/radiology.postman_collection.json)
and optional [API environment](../../../examples/centers/urmila/radiology.postman_environment.json).
Defaults include the user's date range, so **Fetch worklist** is ready for
manual use without a read-enable switch. Change `startDate` and `endDate` in
Variables or the selected Urmila environment. Avoid the earlier UMH environment
with blank dates overriding these values.

**Mark uploaded** and **Send report PDF** both skip before HTTP while
`allowLiveHimsWrite=false`. For mark-uploaded, set the designated `orderid`
and `zipFilePath`; the script creates exactly `{orderId, zipFilePath}` JSON. To test
with authorization, set that flag to `true`, enter a designated test `orderid`
as an exact string and `reportFile` as an accessible local PDF path. Keep the
file field `multipartFile`; let Postman generate its multipart boundary. Reset
the write flag afterward. No real order, response record or file is bundled.

The [signed PACS collection](../../../examples/centers/urmila/outbox.postman_collection.json)
and [outbox environment](../../../examples/centers/urmila/outbox.postman_environment.json)
use `addonBaseUrl=https://addon.nandico.in`, incoming Basic/HMAC secrets and
`groupId=3438`. Set a test `orderId` and `ftpPath` for STUDY_UPLOADED, and an
allowed downloadable `reportPdfLink` for SIGNOFF. The local Jeevandan receiver
is a different target; do not send Urmila group-3438 events to that localhost
demo. `allowHimsSend=true` permits an event with a fresh ID,
timestamp and signature. HTTP 200 acknowledges durable receiver acceptance;
inspect its delivery job to establish the hospital result. The supplied
`signoff.json` and `study-uploaded.json` use synthetic group 900003 for
simulations only.

The importable JSON exports and CLI-ready `radiology-v3` / `outbox-v3` folders
are checked against the same local contract. Credential-free YAML environment
templates are included for the CLI. Update both export and v3 representation
when changing a request. No Postman workspace binding was changed.

## Verification and deployment

```bash
npm test
npm run test:hims
npm run test:msgclub
npm run test:jeevandan
npm run test:urmila
```

The Urmila suite starts a local Postman simulation and exercises the real
receiver, SQLite repository, worker, PDF transport, worklist CLI, and both saved
collections using synthetic data. It records exact encoded query parameters,
lowercase multipart names, PDF bytes, deduplication, re-uploads and revised sign-offs, exact lower camelCase upload
JSON, incoming auth, review/retry outcomes and filtering of view events. The mock is
derived from the supplied document and user confirmation, with locally chosen
failure/ACK responses. It proves adapter behavior against these stand-ins, not
live hospital persistence or production readiness.

The original 14 December implementation was inactive and filtered upload
events because that endpoint was not supplied then. The 19 December update adds
the new upload contract; historical report jobs and group snapshots are kept
unchanged. Activation results are recorded in `docs/deployments/`.
Before an authorized deployment, run all center regressions, back up
code/private environment/datastore, and verify every center's health and safe
ingress/configuration after an authorized deployment. Never rewrite historical
events/jobs or lose newly accepted work on rollback. The Node backend does not install scanner listeners. The separate Python
worklist source kit below supplies that scanner-facing role.

## MediMind-style Python scanner app

The separate [worklist app](fetch%20worklist%20code/WINDOWS.md) follows the supplied
`medimind-ris.zip` Windows bundle and companion `medimind-ris (1).zip` Python
source layout. Its own `main.py`, `config.txt`, `utils/utils.py`, requirements,
build scripts, rotating logs and DICOM MWL listeners are confined to this center.
The portable source kit is `fetch.zip`; no downloaded binary or API key is reused.

Normal C-FIND queries fetch only today's India date. To test a custom day from
VS Code, run `python main.py --test-date 2026/11/01` in **fetch worklist code**;
add `--fetch-only` to inspect JSON immediately without listeners. See `WINDOWS.md`
for Python setup, scanner configuration, blank-modality handling and native
Windows builds. Default AE is `URMILA_MWL`, ports 22396–22401, group 3438.
No startup task or live API request is created by adding the source kit.
