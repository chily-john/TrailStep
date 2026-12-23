---
"@mountains/flows": patch
---

`architectureCharter` now reads its cached inventory from `.mountain/arch/architecture-inventory.json` instead of the legacy `.trailstep/arch/architecture-inventory.json` path, matching the generic `@mountains/arch` default output layout. The repository inventory script and TrailStep policy launcher dead-code backlog also point at `.mountain/arch/...`; the behavior change is a default cache-path relocation with no workflow API change.
