---
"@trailstep/create-flows": patch
---

Architecture inventory loading fails closed on a cached inventory whose manifest is marked unavailable or whose analyzed roots/ranks are empty, so a degraded cache cannot bypass the inventory failure contract. Mechanical-rule injection now requires an explicit positive TrailStep gate declaration (an `arch:check` script, the repo-local inventory script, or a README that documents a TrailStep gate command); negated or unrelated mentions of "mechanical rules" or an "Architecture gate" heading no longer inject TrailStep rules into other projects.
