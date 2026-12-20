# Integration isolation

User requirement: adding or changing an integration must preserve all previously working integrations.

- Keep center-specific configuration, workflows, templates, payload mapping, and providers in `src/centers/<center>/`. Keep common infrastructure in `src/shared/`.
- Scope changes to the requested center. Preserve other centers' group IDs, routing, templates, endpoints, credentials, and environment values.
- Preserve stable provider IDs, historical job configuration snapshots, deduplication, authentication, and acknowledgement behavior. Keep database migrations backward compatible. Do not rewrite or resend historical jobs as part of an unrelated integration change.
- For shared infrastructure changes, verify every registered center, including existing centers that are outside the requested integration.
- Before deploying changes that affect delivery, run `npm test`, `npm run test:hims`, and `npm run test:msgclub`, plus regression suites for any additional centers. Resolve regressions before deployment. Documentation-only changes do not require test reruns.
- Use synthetic data and simulation targets for regression tests. Use designated test inputs for live business checks; do not send unrelated live HIMS or WhatsApp messages.
- Before deployment, back up the existing code, private environment, and datastore. Preserve other centers' settings, accepted events, and jobs. After restart, verify service health and safe ingress/configuration checks for both the changed center and existing centers. If rollback is needed, preserve newly accepted work.

# New worklist app pattern

- For future hospital fetch-worklist apps, follow the user-supplied MediMind RIS
  layout and scanner-triggered workflow: `main.py`, `config.txt`, `utils/utils.py`,
  pinned Python requirements, per-modality DICOM MWL listeners, rotating logs and
  a portable Windows build/startup kit. Urmila's implementation is in
  `src/centers/urmila/fetch worklist code/`; its `WINDOWS.md` documents operation.
- Default normal operation to today's hospital day (Asia/Kolkata), recalculated
  per query. Keep custom dates explicit and limited to testing. Derive each
  hospital's dates, auth, response normalization and mapping from its own contract.
- Use independent ports, AE titles, executable names, logs and startup task names.
  Never copy credentials or invent missing modality, patient MRN or appointment
  information. Validate with synthetic local HTTP and DICOM peers.
- This pattern applies to new/requested work. Do not retrofit or change the
  working KRJ or Ramsnehi integrations unless the user explicitly requests it.
