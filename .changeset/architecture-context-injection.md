---
"@trailstep/create-flows": minor
---

Implementation flows now resolve a project's accepted architecture rulings and inject the
sections each step declares into that step's prompt.

A project's rulings are read from `<project>/architecture/` once per run, before the first
agent step, and held in run state. The `create-or-improve-implementation-strategy` step
renders `charter#critical-product-guarantees` and `charter#named-replaceable-boundaries`,
so the planner argues from the project's own guarantees and replaceable boundaries instead
of generic conventions. Rulings are injected as content, never as a path the agent is told
to read, and prompt builders stay pure and take the resolved content as input.

Rulings are resolved once and never re-resolved on resume: a resumed run keeps the rulings
it started with, so a charter edited mid-run cannot silently re-plan later steps, and a ref
that stopped resolving cannot turn a resume into a spurious step-drift failure.

Behaviour change: `architecture/` is now required for these flows. A project without it
fails before any agent runs with `architecture_context_missing` and a message naming the
architecture-charter workflow (the future `init`). There is no silent fallback to an
unguided prompt. Further failures are typed too: `architecture_context_ref_unknown`,
`architecture_context_ref_ambiguous`, `architecture_context_incomplete` and
`architecture_context_state_missing`.

This covers the tracer slice only: one declaring step, wired through both the
`take-it-away` and `grill-it-away` entrypoints, sharing the `load-architecture-context`
step. Remaining implementation steps and `@trailstep/sub-agents` are not wired yet.
