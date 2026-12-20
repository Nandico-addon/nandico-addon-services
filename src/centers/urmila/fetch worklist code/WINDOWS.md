# Urmila Hospital scanner worklist app

This Python app follows the supplied MediMind RIS layout: `main.py`, `config.txt`,
`utils/utils.py`, pinned requirements and a portable Windows app folder. A scanner
C-FIND triggers an Urmila worklist GET and receives DICOM worklist datasets.
Startup and DICOM Echo do not fetch patient data. It uses its own files, ports,
AE title, executable, logs and startup tasks; KRJ and Ramsnehi are unchanged.

## Run from VS Code

Open this **fetch worklist code** folder in VS Code. Install Python 3.10+ and
open a terminal. On Windows:

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Normal app: today's date only in **Asia/Kolkata**, recalculated for each scanner
query (including after midnight without restarting):

```powershell
.\.venv\Scripts\python.exe main.py
```

For a custom single-day test, stop the normal copy first and run:

```powershell
.\.venv\Scripts\python.exe main.py --test-date 2026/11/01
```

The app waits for scanner requests; it has no main window or periodic polling.
On the scanner select the test day or leave the date empty. Stop with Ctrl+C.
Restart without `--test-date` to return to today. A scanner date range never
widens the HTTP fetch beyond the selected day; nonmatching dates return an
empty DICOM success without an API request. Invalid dates return `0xA900`.

To inspect JSON immediately without starting scanner listeners, explicitly run:

```powershell
.\.venv\Scripts\python.exe main.py --fetch-only --test-date 2026/11/01
```

Omit `--test-date` to inspect today. These commands send a worklist GET and print
patient records to your local terminal. They do not require a PACS group, Basic
credentials or API key as HTTP parameters. Group 2396 in config scopes the app's
stable study UIDs; the hospital URL is independent of the add-on receiver.

On Linux, use `python3 -m venv .venv` and `.venv/bin/python` instead.

## Listener configuration

Edit the `config.txt` next to `main.py` or the installed EXE. Defaults:

| DICOM modality | TCP port |
| --- | ---: |
| CT | 22396 |
| MR | 22397 |
| US | 22398 |
| DX | 22399 |
| CR | 22400 |
| MG | 22401 |

Called AE: **URMILA_MWL**. Set each scanner's destination to the worklist PC's
LAN IP and matching port. Remove unused `[ris]` entries. Check for local port
conflicts before installing; do not change working KRJ settings. Permit the
chosen ports through Windows Firewall on the scanner network.

The API request is exactly:

`GET https://rdinterface.umhraipur.com/api/v1/worklist?startDate=YYYY%2FMM%2FDD&endDate=YYYY%2FMM%2FDD`

Both dates are equal. No modality, API key or hospital Bearer token is sent.
TLS verification remains enabled, redirects are refused, and responses are
limited to 5 MiB. A bare array or up to three JSON string wrappers are accepted.
There is no mark-uploaded/report request in this app.

The API's nonblank modality is filtered locally: MRI maps to MR and XR/X-RAY
can serve the selected DX or CR listener. Supported listener types do not prove
the hospital has orders for every modality. The observed API response contained
blank modality fields. **Confirm what modality those orders belong to** and set
`blank_modality=CT` (or another enabled modality) only when that is correct.
The default is blank; an unclassified order produces `URMILA_MODALITY_REQUIRED`
and DICOM `0xC000` instead of being assigned to every scanner. Raw `--fetch-only`
can inspect these rows before choosing the mapping.

## Identity and scheduling

Exact `orderId` strings, including leading zeros, become Accession Number,
Requested Procedure ID, Study ID and Scheduled Procedure Step ID. DICOM SH IDs
must be ASCII and at most 16 characters; oversized IDs fail explicitly without
truncation. PACS must preserve this accession as `originReferenceId` for the
separate upload/sign-off integration.

The supplied schema lacks a confirmed patient MRN and per-row appointment time.
Patient ID therefore uses orderId with issuer `URMILA_ORDER` (a per-order identity,
not a longitudinal patient record). A single-day API query supplies the service
day; appointment time and sex remain empty. Confirm hospital date-filter behavior
before clinical rollout. Patient names, birth dates, ages, mobile numbers,
referring doctors and test descriptions use the available fields. Composite ages
such as `45Y0M` become DICOM `045Y`; `0Y3M` becomes `003M`.

A valid vendor `studyInstanceId` is preserved. Otherwise a deterministic UID
uses the Urmila namespace, configured group and exact order ID. Duplicate
identical orders are deduplicated; conflicting copies fail explicitly.
The supported DICOM value lengths are defined by the
[DICOM VR specification](https://dicom.nema.org/medical/dicom/current/output/chtml/part05/sect_6.2.html).
The scanner-triggered handler follows the
[pynetdicom worklist pattern](https://pydicom.github.io/pynetdicom/stable/examples/basic_worklist.html).

## Windows executable and startup

Run on Windows to build the native app, including local synthetic regressions:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\build.ps1
```

Output: `dist\UrmilaWorklist-Windows-x64.zip`. Copy the entire
`build\windows-package\UrmilaWorklist` folder to `C:\UrmilaWorklist`, including
`UrmilaWorklist.exe`, `_internal` and `config.txt`. No Python is needed on the
destination PC. This source kit was tested on Linux; a native Windows build
and real scanner display remain to be verified on Windows.

Double-click the EXE for manual background operation. Inspect
`urmila-worklist.log` for `app.ready` and one `worklist.listening` per enabled
modality. Stop a manual instance before launching another.

Use **Enable Startup.cmd** for sign-in startup, or **Enable PC Startup.cmd**
for boot startup (Windows administrator prompt). Install one mode only.
**Start Worklist.cmd**, **Stop Worklist.cmd**, **Check Status.cmd** and
**Disable Startup.cmd** manage only `UrmilaWorklist-*` tasks. They do not manage
KRJ, Jeevandan, Ramsnehi or MediMind tasks. Startup always uses today's date;
testing overrides are manual only. No task is installed just by opening source.

Before replacing an installed app, back up its folder, stop it, preserve its
config and logs, replace the executable and matching `_internal`, then restart.

## Logs and offline verification

```powershell
Get-Content .\urmila-worklist.log -Tail 50 -Wait
.\.venv\Scripts\python.exe -m unittest discover -s . -p test_worklist.py -v
.\.venv\Scripts\python.exe diagnose-startup.py
```

Metadata logs rotate daily with five backups. Leave `log_payloads=false` for
normal use; enabling it records patient query/response data locally. DICOM errors
include safe error codes and correlated request IDs. HTTP/JSON/configuration
failures return `0xC000`; successful matches return `0xFF00`, followed by
`0x0000`; successful empty results return `0x0000`.

The regression suite uses only synthetic loopback HTTP/DICOM peers and private
temporary configurations. The listener diagnostic opens and closes configured
ports without a hospital request; stop a running copy first. Keep `simulation_url`
blank for real use. Loopback simulations require the explicit test environment
`URMILA_WORKLIST_TEST_MODE=1`; the shipped app does not set it.
