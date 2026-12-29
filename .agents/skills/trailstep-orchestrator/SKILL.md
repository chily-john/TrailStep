---
name: trailstep-orchestrator
description: Use when the owner asks for a feature or change in a Mountain project and wants it implemented, reviewed, or validated through TrailStep's durable orchestrator workflow.
---

# TrailStep orchestrator

Use this skill when the owner asks for a feature or change in a Mountain project
and wants it implemented, reviewed and validated, rather than only planned or
discussed.

## Invocation mechanics

1. Start the `orchestrator` workflow with the owner's full request or
   conversation (not a summary) via the TrailStep CLI or MCP:
   - CLI: `trailstep workflows describe @mountain/flows#orchestrator` then
     `trailstep @mountain/flows#orchestrator --input-file orchestrator-input.json`
   - MCP: `trst_describe_workflow` for the input schema and example, then
     `trst_run_workflow` with `{ request, context?, maxActions? }`.
2. Watch the run with `trailstep watch <runName>` or `trst_watch`.
3. Surface any pending wait to the owner and carry their answer back:
   answer with `trailstep answer <runName> <waitId> --json '{"answer":"..."}'`
   (add `--branch <branchId>` when the wait is on a task branch) plus
   `trailstep continue <runName>`, or with `trst_answer` (pass `branchId` when
   applicable; `continueAfterAnswer: true` resumes in one call) and
   `trst_resume`. The owner's conductor question uses wait id `owner-answer`;
   cell questions use their own wait ids/branches.
4. When the run reaches a terminal state, read the terminal output with
   `trailstep output <runName> --message`.

The workflow's description (visible through `trailstep workflows describe
@mountain/flows#orchestrator` and `trst_describe_workflow`) carries the full input, charter,
dispatch, wait and budget contract; do not restate or replace it here.

## Invariants

- Do not implement, edit, review or validate the work yourself.
- The orchestrator workflow loads the project's accepted `.mountain/` charter
  and dispatches bounded agent cells for every implementation, review and
  validation; it fails closed when the charter is missing.
- Carry the owner's full request verbatim and relay only genuine owner
  decisions through waits; do not silently answer waits for the owner.
