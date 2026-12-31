---
"@trailstep/cli": minor
---

Add project-owned saved flows in `.mountain/flows/<name>.json` (schemaVersion 1) with fail-closed descriptor validation, deterministic `$from` boundary mappings and a durable composition runtime over resolvable workflow refs. Saved flows resolve through the shared CLI resolver as `flow://<name>` for run, workflows list/describe, input-template, retry and continue, with typed `saved_flow_*`/`composition_*` machine errors, suggestions, static cycle rejection and catalog entries that display the saved-flow name. Add `trailstep pipe "<ref> | <ref> [| ...]"` with in-process quote-safe parsing, shared input flags, durable `pipe://<base64url>` refs, `--save <name>`/`--force` atomic store writes after validation, and `--json` machine-mode detection. Composition failures are preserved as typed `composition_stage_failed` details across run, pipe, retry and continue (including background machine continue envelopes).
