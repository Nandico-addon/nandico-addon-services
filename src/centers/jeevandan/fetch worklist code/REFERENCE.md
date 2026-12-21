# Jeevandan worklist release — 21 December 2026

This center follows the user-required MediMind/Urmila app layout and scanner
workflow while retaining Jeevandan's own API contract:

- `main.py`, `config.txt`, `utils/utils.py`, pinned requirements, per-modality
  DICOM MWL listeners, rotating logs and a native Windows build/startup kit.
- Today in Asia/Kolkata on each normal scanner query. A scanner date range
  cannot widen that single-day fetch; `--test-date YYYY-MM-DD` is explicit.
- `--fetch-only --modality CT` prints today's API JSON without listeners;
  add `--test-date YYYY-MM-DD` for a designated custom-date test.
- Bearer token from private environment or api-token.txt; no credentials are
  bundled. ISO dates and the selected hospital modality are sent to `/worklist`.
- Bare arrays and the observed `{orders,count}` envelope are accepted. Exact
  order IDs and deterministic study identities are retained. Missing patient
  MRNs/appointment times are not fabricated.
- Jeevandan keeps AE JEEVANDAN_MWL, ports 12396–12400, its own executable,
  logs and startup task names. Normal startup does not call the hospital API.

Nineteen local real HTTP/DICOM tests passed on Python 3.10.12 using requests
2.32.5, pydicom 3.0.2 and pynetdicom 3.0.4. Native Windows build and scanner
presentation remain to be verified on Windows. No live hospital API request or
startup installation was performed by verification. See WINDOWS.md.

The historical local demo group is 2396. Production 2396 belongs to Urmila;
Jeevandan needs a separate confirmed production group before activation. The
group in this scanner app scopes deterministic UIDs and is not an API parameter.
