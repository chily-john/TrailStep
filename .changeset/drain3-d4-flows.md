---
"@trailstep/create-flows": patch
---

`architectureCharter` now fails closed with `architecture_charter_inventory_unavailable` when a brownfield project has neither `scripts/arch-inventory.ts` nor `.trailstep/arch/architecture-inventory.json`, matching the contract instead of silently building a reduced ledger. Bounded draft correction re-prompts clear the previous correction context so a later routing or coverage correction never carries stale diagnostics or revision text. The human checkpoint message renders each finding's severity label and finding text alongside the required change.

Feature-implementation prompts inject TrailStep's mechanical architecture-rule section only when the target project's own architecture or manifest declares the gate (`arch:check` script, `scripts/arch-inventory.ts`, or an architecture README declaring the gate); projects that declare none receive no TrailStep rule vocabulary. `implement-green` now carries the resolved architecture context itself so the gate applies consistently.
