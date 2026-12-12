---
"@trailstep/create-flows": minor
---

Declare the package's workflow routing and prove it mechanically.

`workflows` is a new public manifest listing, per registered workflow, the ordered step ids a run
visits. `architectureCharter` declares one route per scenario (`greenfield`,
`brownfield-evidence-only`, `brownfield-research`, `discovery-follow-up`); `takeItAway` declares
`completed`, `planning-checkpoint`, `strategy-review-retry` and `validation-doctor`; `grillItAway` is a
flat route because it only adds the grilling step before the shared feature-implementation route.
Revisits (a reviewer revision, a second story, a failed story review) repeat ids that are already
declared.

A new `workflow-routing.test.ts` keeps the declaration honest without changing any workflow: it
inventories every `step({ id: "..." })` literal under `src/` with the TypeScript AST (resolving a
const-string id, failing loudly on a computed one) and requires it to match the declared id set
exactly, requires the manifest keys to equal `package.json#trailstep.workflows` with each registration
resolving to a defined workflow, and runs a stubbed in-process greenfield `architectureCharter` dry run
whose visited `step.started` ids must equal the declared route.

The one production change is `createDiscoveryStep`, which now declares its two step ids literally
(`discover`, `discover-follow-up`) instead of computing `step({ id: options.id })`, so the inventory can
read them. Behaviour is unchanged: both branches share the same implementation.
