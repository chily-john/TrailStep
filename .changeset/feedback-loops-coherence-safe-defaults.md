---
"@mountain/flows": minor
---

Tighten feedback-loop coherence and safe defaults across the generic workflows:

- Unify project-contract resolution behind one shared snapshot (`shared/project-context/`) with per-consumer policies for architecture, verification, and surface contracts; orchestrator, `validation`, `implementationLoop`, `projectReview`, and `retro` persist the snapshot so completed-step replay never re-reads `.mountain/` or `package.json`, and missing/corrupt persisted state fails closed with `project_contracts_state_missing`/`project_contracts_state_invalid`.
- Make `implementationLoop` prepare fail fast: unusable contracts persist `readiness: "blocked"` with bounded blockers and route straight to `done` blocked without plan/implement/fix.
- Make the `package.json` fallback honest (no synthetic `build` real-surface fallback) and exclude writing keys (`generatedSync`) from deterministic verify commands and gate evidence (`verify_excluded_key`).
- Render optional verification and surface contracts read-only into `projectReview`/`retro` prompts without implementer/validator imperatives, and align prompt/README wording with the structural done gate (fresh reviewer + runner verify evidence only; validator/real-surface observation is prompt guidance).
- Unify deterministic command execution through the shared managed command runner, harden child-process cleanup (process-group termination and Windows argv handling), and extend real-surface smoke/sandbox coverage with deterministic `validation` focused-tier and `implementationLoop` fail-fast fixtures.
