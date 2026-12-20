# Reference and local verification

User request: inspect `medimind-ris.zip`, follow the same fetch-worklist app
pattern for Urmila and future centers, preserve KRJ and Ramsnehi. Normal Urmila
use fetches today only; custom dates are for explicit testing.

References inspected on 20 December 2026:

- Windows bundle `medimind-ris.zip`, SHA-256
  `42fff7efc2c0d1a3e04d5959cc04ad4ed9562b224b2e00c30e09d0b306f8ef4b`.
  Contains `main/main.exe`, Python runtime and supporting libraries.
- Matching source `medimind-ris (1).zip`, SHA-256
  `ae01d909211b98f4511453c02dce4a949c7d9346bd4859d4e2d026e6d40f1673`.
  Contains `main.py`, `config.txt`, `requirements.txt`, `build.ps1` and
  `utils/utils.py`. Reviewed as text; the supplied executable was not run.

The retained pattern is a per-modality scanner-triggered DICOM worklist service,
configuration beside the application, rotating logs and a portable Windows
folder. The independent center-scoped Jeevandan implementation supplied tested
DICOM matching/startup infrastructure; its source files were only read.

Urmila-specific differences from the supplied MediMind source:

- Urmila endpoint and slash dates, equal start/end dates for one hospital day.
- No MediMind API key, modality query parameter or tomorrow default.
- Bare/JSON-string array normalization and preserved exact order identifiers.
- Stable or valid vendor study UIDs, bounded TLS-verified GETs, explicit failures,
  proper DICOM identities and no fabricated patient sex or appointment time.
- Blank modality requires a confirmed explicit mapping.
- Separate Urmila ports, AE title, log file, executable and startup tasks.

Local verification used Python 3.10.12, requests 2.32.5, pydicom 3.0.2 and
pynetdicom 3.0.4. The 17 tests in `test_worklist.py` passed against real loopback
HTTP/DICOM peers. Backend suites passed: unit 53 (eight gates skipped), HIMS 14,
MsgClub 9, Jeevandan 12, Urmila 14 (94 synthetic HTTP events).

No live hospital business request, scanner query or startup installation was
performed. A native Windows executable was not built in this Linux environment.
The supplied Windows build script runs the same local regressions before
packaging. Verify a Windows build, scanner presentation, blank-modality mapping,
hospital filtering and patient-identity policy before clinical use.
