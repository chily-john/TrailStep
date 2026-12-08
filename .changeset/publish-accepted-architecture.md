---
"@trailstep/core": minor
"@trailstep/authoring": minor
"@trailstep/create-flows": minor
---

Publish the accepted architecture charter into the target project, and add the core handle it needs.

`@trailstep/core` gains `projectDirectory()` (re-exported by `@trailstep/authoring`): the absolute path of the project a run targets, resolved as `projectCwd ?? cwd ?? process.cwd()`, the same order run initialization uses. Workflows previously had no supported way to name the project root, so anything that had to write into the project had to guess it from an artifact path, which is wrong whenever `runsRoot` lives outside the project.

`architectureCharter` now publishes on acceptance. After the human checkpoint accepts, a new deterministic `publish-accepted-artifacts` step copies the accepted set into `<project>/architecture/`: a generated `README.md` index with provenance and a generated-file marker, `charter.md`, `open-questions.md`, and `decisions/ARCH-00N.md`. The copies are byte-identical to the accepted run artifacts, so later agents and workflows can read the accepted architecture without the run directory, which is prunable runtime state. Agents stay read-only and nothing writes to the project before acceptance.

Publishing is idempotent and guarded: a directory whose README carries the marker is replaced (`overwritten`), a directory the workflow did not generate is refused with `architecture_charter_publish_conflict` before anything is written, and no timestamps are emitted so an unchanged acceptance republishes identical bytes. The accepted output gains an additive, optional `architecture` field reporting the published paths plus the created/overwritten sets; outcomes recorded before this change remain valid. The checkpoint message now states that accepting writes `architecture/`, and the workflow, README, agent prompts and documentation no longer claim the target project is never written.
