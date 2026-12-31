# Contributing to TrailStep

Thank you for helping improve TrailStep. This project welcomes issues, ideas, docs, tests, and pull requests, while keeping final product direction and releases under maintainer control.

## Ways to contribute

- Open an issue for bugs, confusing docs, rough edges, or feature ideas.
- Comment on existing issues with reproduction details, use cases, or design feedback.
- Submit small pull requests for docs, tests, bug fixes, and scoped improvements.
- Discuss larger changes before implementing them so we can avoid wasted effort.

## Before opening a pull request

1. Check existing issues and pull requests for overlap.
2. For user-facing features, API changes, workflow semantics, release behavior, or architecture changes, open an issue first and wait for maintainer direction.
3. Keep pull requests focused. Smaller PRs are much easier to review and merge.
4. Include tests or explain why tests are not practical for the change.
5. Update the affected package README (or the canonical OpenViking docs) when user-facing behavior changes; see [Documentation](#documentation).

## Local setup

TrailStep uses Node 24+ and pnpm workspaces.

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm smoke:surface
```

## Command ladder

edit → package `test:fast` → `pnpm lint:changed` / `pnpm typecheck:changed` → `pnpm verify:quick` → `pnpm verify` (pre-PR) → `pnpm preflight` (integration/validator)

- `pnpm verify:quick` is the changed-scope fast gate (`lint:changed` + `arch:check --changed`) and is **not a full typecheck substitute**. It is a fixed alias that forwards no arguments, so `pnpm verify:quick -- --base <ref>` does not set the base: supply it via `TRAILSTEP_CHANGED_BASE` or `GITHUB_BASE_REF`, or run the changed lanes directly (`node scripts/changed-lane.ts lint --base <ref>`, `pnpm arch:check --changed --base <ref>`); `arch:check --changed` can also resolve a git upstream/remote default branch, and either half fails closed when no merge base resolves.
- `pnpm verify` is the pre-PR gate and runs cheap checks first, then lint, typecheck, full `arch:check --check`, dead-code gate, and fast tests.
- `pnpm smoke:surface` is self-contained: it runs `pnpm build` and then the real-surface smoke suite (trailtest CLI/workflow/core plus MCP in-memory and dashboard generated-run checks), leaving no repo artifacts. Direct `node scripts/smoke-surface.ts` is post-build maintenance, requires a prior `pnpm build`, and fails loudly when built dist artifacts (including `engine/mcp/dist/index.js`) are missing.
- `pnpm preflight` is the CI-equivalent local check for integration/validator work, not every edit. It includes the lockfile/public-package/local-artifact, lint, typecheck, manifest/skill drift, build, pack dry-run, architecture (full, changed, ratchet), dead-code gate, fast-test and e2e gates. It needs a base ref (`--base <ref>`, `TRAILSTEP_CHANGED_BASE`, or `GITHUB_BASE_REF`), resolves it once to a merge base for the changed/ratchet stages, fails closed without one, and includes `pack:consumer:check` only when `TRAILSTEP_PREFLIGHT_PACK_CONSUMER=1`.

Useful release/readiness checks:

```bash
pnpm check:public-packages
pnpm run pack:public:dry-run
node scripts/check-local-artifact-ignore.ts
```

## Documentation

TrailStep's canonical documentation and design/architecture records live in the OpenViking doc store at `viking://resources/trailstep/docs/`, not in an in-repo `docs/` directory. The OpenViking setup guide is committed as [`OPENVIKING.md`](OPENVIKING.md).

In-repo documentation is limited to:

- this contributor guide and the root [`README.md`](README.md);
- package READMEs (`engine/*/README.md`, `mountain/*/README.md`), which ship to npm;
- the generated, accepted architecture charter copy under `.mountain/`, which is replaced by a later accepted `architecture-charter` run rather than hand-edited;
- `OPENVIKING.md`, kept outside the store so its rebuild instructions survive.

Root repository metadata and agent/community files (`AGENTS.md`, `CLAUDE.md`,
`README.md`, `CODE_OF_CONDUCT.md`, `GOVERNANCE.md`, `SECURITY.md`,
`SUPPORT.md`, the PR template) are repo metadata, not the canonical
documentation tree.

Do not add a repo `docs/` or `examples/` directory. Update the relevant package README for package behavior, and write or update canonical project docs in OpenViking through the maintainer doc workflow.

## Changesets and versioning

TrailStep uses Changesets for package versioning.

If your PR changes published package behavior, add a changeset:

```bash
pnpm changeset
```

Choose the version bump intentionally:

- `patch`: bug fixes, internal improvements, docs that affect published package metadata.
- `minor`: backwards-compatible features or new public capabilities.
- `major`: breaking API/CLI/workflow behavior changes.

When unsure, ask in the PR. Maintainers may edit or request changes to the changeset before release.

## Pull request expectations

A good PR includes:

- A short summary of what changed and why.
- Linked issue or context when applicable.
- Tests/docs updates when relevant.
- Validation results, especially `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build`.
- Clear non-goals if the PR intentionally leaves something out.

## Maintainer control and project direction

Maintainers may close, redirect, or defer changes that do not fit the project direction, even if the implementation works. That is not a rejection of the contributor; it is how the project stays coherent.

Large changes should start with an issue or design discussion. Maintainers make final calls on scope, architecture, release timing, and compatibility policy.

## Contribution license

By contributing to this repository, you agree that your contributions are licensed under the same license as the project: Apache-2.0.

## Code of conduct

Participation in this project is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
