---
"@trailstep/core": patch
---

Give the three tiered policies one parameterized tier bag, and merge the authoring/specifier/violation
duplicate shapes.

`ResolveRetryPolicyOptions`, `ResolveTimeoutPolicyOptions` and `ResolveSpawnRetryPolicyOptions` were
three restatements of one shape — `{ global?, workflow?, step? }` — differing only in the untrusted
payload type. The rank-0 contract now declares that bag once as `PolicyTierBag<TPolicy>`, and each
policy module keeps its published `Resolve*Options` name as an alias of it. No public name, field, or
precedence rule changed: the aliases resolve to the same three optional tiers, and a config that
type-checked before still does.

The private checker's `CollectedSpecifier` and `PackageSourceSpecifier` are now one type (the engine's)
and `ExportSurfaceViolation`/`TsconfigViolation` are one `RepoShapeViolation` record. Neither name was
published.
