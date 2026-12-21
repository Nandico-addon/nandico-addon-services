# Jeevandan worklist app for Windows

This is a separate build kit with the same layout and background operation as
the user-supplied MediMind-style app pattern. It fetches Jeevandan HIMS orders when an imaging machine sends a
DICOM worklist query. It never calls mark-uploaded or send-report, reads report
files or installs the PACS outbox receiver.

## Build the app

On Windows 10/11 x64, install Python 3.10 or newer with the `py` launcher. Extract
the whole source kit, open PowerShell inside **fetch worklist code**, and run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\build-windows.ps1
```

The build creates a local Python environment, installs pinned dependencies,
runs the local synthetic HTTP/DICOM tests and stops if they fail. Then it
produces:

```text
dist/
  JeevandanWorklist-Windows-x64.zip
build/windows-package/
  JeevandanWorklist/
    JeevandanWorklist.exe
    _internal/
    config.txt
    api-token.example.txt
    manage-startup.ps1
    Enable PC Startup.cmd
    Enable Startup.cmd
    Start Worklist.cmd
    Stop Worklist.cmd
    Check Status.cmd
    Disable Startup.cmd
    WINDOWS.md
```

Copy the **entire** `build\windows-package\JeevandanWorklist` folder to a permanent writable
location on the scanner-network PC, for example `C:\JeevandanWorklist`. Keep
`_internal` with the EXE. The destination PC does not need Python. This source
kit was verified on Linux with real local HTTP/DICOM peers; native Windows
build and scanner-display verification must be done on Windows.

## Configure Jeevandan

Edit the `config.txt` beside the installed EXE. Default demo settings:

| DICOM listener | HIMS modality parameter | TCP port |
| --- | --- | --- |
| CT | CT | 12396 |
| MR | MRI | 12397 |
| US | US | 12398 |
| DX | XR | 12399 |
| CR | XR | 12400 |

Called AE title: **JEEVANDAN_MWL**. Bind address: `0.0.0.0`. API:
`https://api.jeevandanhealth.org/api/v1/worklist`. Demo PACS group: **2396**.
Group ID scopes deterministic Study Instance UIDs; it is not an API parameter.
Use the worklist PC's LAN IP in scanner settings, not `0.0.0.0`.

These ports and scheduled-task names are separate from KRJ's defaults. Adjust
them for the installation without changing any working KRJ app configuration.
Enable only the modalities used at the site by removing unneeded `[ris]` entries.
Keep their matching `[modalities]` entries. For MR, change `MR=MRI` to `MR=MR`
if the hospital confirms that code. XR is the API code for either the CR or DX
listener; the scanner's selected listener determines the returned DICOM modality.
Do not configure MG: the supplied Jeevandan contract does not list mammography.

Create **api-token.txt** beside the installed `config.txt`, containing only the
hospital Bearer token, without quotes or the `Bearer ` prefix. The provided
`api-token.example.txt` is instructions, not a credential. Alternatively set
the Windows environment variable **HIMS_JEEVANDAN_API_TOKEN** before starting
the app. An environment token takes precedence over the file. Token files and
logs are not included in source or portable ZIPs.

The app can start listeners and answer DICOM Echo without a token; worklist
queries return a clear `JEEVANDAN_TOKEN_REQUIRED` failure until credentials are
configured and the app is restarted. Missing credentials do not cause a live
API call. Keep `simulation_url` blank outside local synthetic tests. TLS
verification is always enabled and redirects are rejected.

## Identity and dates

The user confirmed that Jeevandan order IDs have been changed to fewer than
16 characters. Each ID must be a nonempty ASCII string with at most 16
characters and no padding, control characters or backslashes. The app preserves
it exactly in Accession Number, Requested Procedure ID, Scheduled Procedure
Step ID and Study ID, including leading zeros. Overlength IDs fail with
`HIMS_ORDER_ID_TOO_LONG`; they are never truncated or replaced.
Accession Number is a DICOM SH value with a 16-character limit:
[DICOM data dictionary](https://dicom.nema.org/medical/dicom/current/output/chtml/part06/chapter_6.html),
[DICOM VR definitions](https://dicom.nema.org/medical/dicom/current/output/chtml/part05/sect_6.2.html).

PACS must preserve this accession as `payload.originReferenceId` when it later
sends upload/sign-off events to the separate add-on. Do not substitute a parent
patient ID. Stable Study Instance UIDs derive from the center, group and exact
order ID, so repeated queries do not create random study identities.

The supplied API has no hospital patient MRN. Patient ID therefore uses the
order ID with issuer `JEEVANDAN_ORDER`, creating a per-investigation identity.
This is not a longitudinal patient MRN; confirm this policy with PACS before
clinical rollout. Gender and scheduled time remain blank because the API does
not supply them. Patient name, age, birth date, mobile, referring doctor and
investigation description are mapped from documented fields.

The API returns a flat array or `{orders: [...], count: ...}`. Unlike KRJ, it
does not supply a scheduled-order date in each row. Normal scanner queries make
one single-day API request for **today in Asia/Kolkata**, recalculated for every
query. A scanner date range cannot widen the fetch beyond today. A date that
does not match today returns empty DICOM success without HTTP. The service day
comes from the API date filter; it is not a confirmed appointment timestamp.

For an explicit custom-date test from VS Code, use `--test-date YYYY-MM-DD`.
The override lasts only for that manually started process. Startup tasks always
use today's date. Conflicting copies of the same order fail explicitly.

## Run in VS Code

Open the whole **fetch worklist code** folder. On Windows, install Python 3.10+
then run in the VS Code terminal:

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Configure the hospital token through **api-token.txt** or the private environment
as described above. Normal scanner app:

```powershell
.\.venv\Scripts\python.exe main.py
```

Custom-day scanner test (select the same day on the scanner, or leave it blank):

```powershell
.\.venv\Scripts\python.exe main.py --test-date 2026-11-01
```

Immediate JSON fetch without starting listeners:

```powershell
.\.venv\Scripts\python.exe main.py --fetch-only --modality CT --test-date 2026-11-01
```

Omit `--test-date` to fetch today. `--fetch-only` requires the hospital modality
code: CT, MRI, MR, XR or US. These explicit fetch commands make hospital GETs
and print patient records locally. On Linux use `python3 -m venv .venv` and
`.venv/bin/python` in place of the Windows launcher/path. Press Ctrl+C to stop
the scanner app. No Desktop duplicate is required.

## Run and stop

Double-click **JeevandanWorklist.exe** to run manually without a console window.
There is no main window. Inspect Task Manager and `jeevandan-worklist.log` for
`app.ready` and a `worklist.listening` entry for each modality. Stop a manual
instance through Task Manager before starting another copy.

For automatic startup at Windows sign-in, double-click **Enable Startup.cmd**.
For startup at PC boot before sign-in, use **Enable PC Startup.cmd** and accept
the Windows administrator prompt. Boot mode uses a local SYSTEM task and should
use `api-token.txt` on the local disk; it may not see your user environment
variables or network drives. Install one startup mode only.

Use **Check Status.cmd**, **Stop Worklist.cmd**, **Start Worklist.cmd** and
**Disable Startup.cmd** to manage the registered task. These scripts manage
only Jeevandan task names; they do not touch KRJ tasks. Keep configuration,
credentials and logs when updating. Back up the existing app folder, stop it,
replace its EXE and matching `_internal` folder, then restart. Remove a startup
task before moving the installed folder and reinstall it at the new location.

Equivalent PowerShell commands:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\manage-startup.ps1 Install -StartupMode Logon
powershell -NoProfile -ExecutionPolicy Bypass -File .\manage-startup.ps1 Status
powershell -NoProfile -ExecutionPolicy Bypass -File .\manage-startup.ps1 Stop
Get-Content .\jeevandan-worklist.log -Tail 50 -Wait
```

The worklist PC must be powered on and awake. Allow its configured ports through
Windows Firewall on the scanner network. Run DICOM Echo from the scanner, then
a worklist query for a date with a designated test investigation. Verify its
accession and demographics on the scanner and in PACS before using real orders.
The service does not prefetch periodically; the scanner query triggers the GET.

## Diagnostics and logs

Metadata-only logs are the default. For an authorized troubleshooting session,
`[logging] log_payloads=true` adds source/query/response payloads containing
patient information. Restrict access to the app/log folder. The token is never
included in request logs and is redacted from payload strings. Logs rotate
daily with five backups. Do not distribute logs or private token files.

The Siemens optional-return-sequence and Fuji retired-group-length handling
from KRJ are retained, while populated patient, modality and procedure matching
keys still constrain results. HTTP/authentication/JSON failures return DICOM
`0xC000`, invalid/unsupported scanner queries return `0xA900`, empty successful
results return `0x0000`, and matching results use `0xFF00` followed by `0x0000`.

From the source folder, these commands use local synthetic peers only:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s . -p test_worklist.py -v
.\.venv\Scripts\python.exe diagnose-startup.py
```

The diagnostic temporarily opens configured ports and closes them without any
HIMS request. Stop a running instance first so its ports are available. If a
worklist query fails, inspect its correlated log entries for API authentication,
query dates, ID-length/conflict errors and listener modality. A DICOM success
from a synthetic test does not establish live HIMS filtering or a particular
scanner's presentation.
