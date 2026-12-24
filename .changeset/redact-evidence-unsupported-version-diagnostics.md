---
"@trailstep/core": patch
---

Redact untrusted parser input from unsupported-version diagnostics in the run-evidence and provider-evidence parsers. The `unsupported-version` messages now name only the expected kind and schema version constants instead of echoing the supplied `kind` and `schemaVersion`; the structured `kind`/`schemaVersion` fields returned in the parse result are unchanged.
