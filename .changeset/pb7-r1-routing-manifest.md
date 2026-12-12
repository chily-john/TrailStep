---
"@trailstep/sub-agents": minor
---

Declare the package's workflow routing and prove it mechanically.

`workflows` is a new public manifest listing, per registered workflow, the step ids a run visits in
order for each terminal scenario (`completed`, and `question` for a turn that asks its parent). All
ten `defineDelegateWorkflow` workflows share one route because they share `initializeDelegateStep`;
`delegateParallel` declares the single-task route, because additional tasks repeat the delegate
steps on their own branch ids in a scheduler-chosen order.

A new `workflow-routing.test.ts` keeps the declaration honest without changing any workflow: it
inventories every `step({ id: "..." })` literal under `src/` with the TypeScript AST and requires it
to match the declared id set exactly (a computed id fails loudly), requires the manifest keys to
equal `package.json#trailstep.workflows` with each registration resolving to a workflow whose id is
its key, and runs stubbed in-process dry runs of `delegate` (completed and question turns) and
`delegateParallel` (one task) that must visit exactly the declared ids in the declared order.
