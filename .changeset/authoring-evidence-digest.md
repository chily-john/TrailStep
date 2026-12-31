---
"@trailstep/authoring": minor
---

Add the read-only `readRunEvidenceDigest` facade helper plus the `RunEvidenceDigestOptions`, `RunEvidenceDigestEntry`, and `RunEvidenceDigestResult` types. It wraps the core run-evidence read lane (`listRunEvidence`/`inspectRunEvidence`) for workflow packages that author against `@trailstep/authoring` without importing `@trailstep/core`. Inputs are explicit (no ambient environment or working-directory reads), options and query budgets are bounded, output is a JSON-serializable digest with coverage/truncation/diagnostics and no raw event trails or transcripts, and there is no mutation seam. Blank `projectDirectory` throws a programmer error; a missing runs root returns an empty result.
