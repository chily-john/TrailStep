# Agent guide

TrailStep is a durable, typed, observable workflow harness for coding agents. It is a TypeScript-first pnpm monorepo and a clean-slate project separate from Workflower. Workflows are authored in TypeScript, discovered from packages, run through a continuation runtime, and observed through persisted local run artifacts.

This root context file contains a map of the codebase. **OpenViking is the canonical documentation and code index for this project**: the full documentation tree lives at `viking://resources/trailstep/docs/` inside the repo index `viking://resources/trailstep/` (setup guide: the committed `OPENVIKING.md` at the repo root). There is no in-repo `docs/` directory; the canonical docs live only in OpenViking. Prefer `openviking_search` / `openviking_find` for discovery and `openviking_read` / `openviking_tree` / `openviking_grep` / `openviking_glob` for traversal. Do not fall back to `rg` / `ls` / direct file reads unless the OpenViking tools are unavailable.

- For "where is X" / "what depends on Y" / architecture questions: use OpenViking `search` / `find` first, then `tree` / `grep` / `glob` to map structure.
- For "why is it built this way" / conventions / known pitfalls: living source and tests are authoritative; read the canonical docs via OpenViking (`viking://resources/trailstep/docs/`) and check nearby package README sections.
- Use OpenViking `read` / `tree` to verify local style, existing APIs, or implementation details in both cases.
- For architecture-charter work: the `architectureCharter` workflow (`architecture-charter`) lives in `@mountain/flows`; its canonical contract is `viking://resources/trailstep/docs/architecture/architecture-charter-workflow-orchestration.md`.
- Do not author new documentation in the repo — write it into the OpenViking doc store (`viking://resources/trailstep/docs/`). Allowed in-repo Markdown is limited to repo-root navigation/community files (`README.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `GOVERNANCE.md`, `SECURITY.md`, `SUPPORT.md`, `CLAUDE.md`), `OPENVIKING.md` (the setup guide kept outside the store so rebuild instructions survive), package-level READMEs (`engine/*/README.md`, `mountain/*/README.md`) for published packages that ship them to npm (private packages such as `engine/dashboard` and `mountain/trailstep-policy` keep READMEs local and are not publishable), and the project-local `.mountain/` accepted architecture charter/decisions/config tree. `.claude`, `.agents` and `.pi` are agent-config directories that may be symlinks or absent in other checkouts and are not documentation targets.
- **Never write to `viking://resources/trailstep/docs` from a local import or restore path.** OpenViking's sync-to-existing deletes entries missing from the source, and the canonical docs exist nowhere else. Refresh the index with `scripts/refresh-openviking-index.sh` (code trees only; every write target is guarded and partial syncs exit non-zero) and snapshot the docs read-only with `scripts/refresh-openviking-index.sh --export-docs [path]` (`ov export`). Repo-root imports must keep `.claude`, `.agents` and `.pi` in `--ignore-dirs` (agent-config directories that may be symlinks or absent in other checkouts; in this checkout `.agents` and `.pi` are ordinary directories and `.claude` is absent).

## Program order (owner-stated, official)

Canonical: `viking://resources/trailstep/docs/architecture/program-roadmap.md`. Read it before proposing
sequencing, and do not reorder phases on your own initiative — propose an amendment there instead.

1. **Architecture charter built in** — the charter workflow, run on TrailStep, producing an approved charter.
2. **Rules + charter encoded into agents** — `trailstep-architecture` skill regenerated from the manifest and
   carrying the charter; `mountain/flows` and `create-flows` cite both.
3. **Re-architecture round under the updated standards.**
4. **Every package expanded and re-architected to those standards** (manifest coverage beyond `core`).
5. **Re-organize into `engine/` / `trailleap/` / `mountain/`.**
6. **`create-flows` structured to the standard** (it becomes `mountain/flows`).
7. **Mountain as a factory on TrailStep** — review prior sessions/runs, grade, propose improvements.
8. **Bug-fix and polish rounds** from factory findings plus `open-issues.md`.
9. **Unrelated greenfield side project** to prove reusability.
10. **Resume TrailStep/Mountain work** from that feedback.

Current phase status and open ordering amendments live in that doc, not here.

## Project Structure

```text
├── engine/               # Unopinionated TrailStep engine surfaces (`@trailstep/*`)
│   ├── core/             # Framework-neutral runtime, shapes, continuation engine, events, agent targeting, provider CLI registry
│   ├── authoring/        # TypeScript authoring helpers layered over core primitives
│   ├── cli/              # `trailstep` workflow discovery, skill checks, config loading, and local execution command
│   ├── mcp/              # TrailStep MCP server (seven static `trst_*` tools over the real CLI machine contract, including `trst_list_runs` as a thin wrapper over `trailstep ps --json`; legacy generated per-workflow tool JSON retired, startup cleanup only)
│   ├── trailtest/        # Workflow testing utilities package surface (`@trailstep/trailtest`)
│   ├── dashboard/        # Svelte/Vite local workflow run observability UI
│   ├── provider-claude/  # Claude Code provider adapter package (`@trailstep/provider-claude`)
│   ├── provider-codex/   # Codex provider adapter package (`@trailstep/provider-codex`)
│   ├── provider-gemini/  # Gemini provider adapter package (`@trailstep/provider-gemini`)
│   └── provider-pi/      # Pi provider adapter package (`@trailstep/provider-pi`)
├── trailleap/            # Composable process block layer (empty until block content is admitted)
├── mountain/            # Opinionated factory layer (`@mountain/*`)
│   ├── flows/            # Reusable workflow package (`@mountain/flows`: orchestrator, agent-cell, architecture-charter, grill-it-away, project-review, retro, take-it-away)
│   ├── create-flows/     # Deprecated `@trailstep/create-flows` compatibility alias for `@mountain/flows`
│   ├── arch/             # Generic architecture checker (`@mountain/arch`)
│   ├── policy/           # Generic manifest schema, defaults and loader (`@mountain/policy`)
│   └── trailstep-policy/ # TrailStep-only policy pack: repo rules and allowlists (private)
├── .mountain/            # Project-local accepted architecture charter, decisions, coverage, limits, and authoring surface lock
├── scripts/              # Single-file repository entry points: pre-install-safe utilities plus post-build maintenance runners (smoke-surface, sandbox, pack/check tools)
├── .github/              # CI, release, dependency review, CODEOWNERS, PR/branch-protection guidance
└── .changeset/           # Changesets release/versioning configuration
```

## Commands

- Install: `pnpm install`
- Lint: `pnpm lint` (`pnpm lint:changed` for changed files only; `pnpm lint:fix` to rewrite)
- Typecheck: `pnpm typecheck` (`pnpm typecheck:changed` for affected packages plus root config)
- Verify: `pnpm verify` (cheap checks first: lockfile-sync + public-package metadata + local-artifact ignore, then lint + typecheck + `arch:check --check` + dead-code gate + test:fast); `pnpm verify:quick` is the changed-scope fast gate (`lint:changed` + `arch:check --changed`) and is **not a full typecheck substitute**.
- Test: `pnpm test`
- Test fast: `pnpm test:fast` (`pnpm test:changed` for changed scope; per-package: `pnpm --filter <pkg> test:fast`)
- Test e2e: `pnpm test:e2e` (only for add/MCP/parallel composition)
- Preflight: `pnpm preflight` / `pnpm verify:full` (CI-equivalent local check including dead-code gate; requires a base ref and is not for every edit)
- Build: `pnpm build`
- Real-surface smoke: `pnpm smoke:surface` (self-contained: runs `pnpm build` then the trailtest CLI/workflow/core smoke plus MCP in-memory and dashboard generated-run smoke tests; no network and leaves no repo artifacts; direct `node scripts/smoke-surface.ts` is post-build maintenance and fails loudly when dist artifacts such as `engine/mcp/dist/index.js` are missing)
- Format: `pnpm format`
- Generated artifact sync: `pnpm arch:sync` (regenerates the architecture skill/prompt and CLI command blocks from their single sources)
- Public package metadata readiness: `pnpm check:public-packages`
- Public package tarball readiness: `pnpm run pack:public:dry-run`
- Packed-tarball consumer chain: `pnpm run pack:consumer:check` (after `pnpm build`)
- Local artifact ignore readiness: `node scripts/check-local-artifact-ignore.ts`
- Sandbox: `pnpm sandbox [--keep] [--skip-init]` (ephemeral full-project repro; `--skip-init` writes a stub-provider config without interactive init or registry install)

## Command ladder

edit → package `test:fast` → `pnpm lint:changed` / `pnpm typecheck:changed` → `pnpm verify:quick` → `pnpm verify` (pre-PR) → `pnpm preflight` (integration/validator)

- `pnpm verify:quick` is the changed-scope fast gate (`lint:changed` + `arch:check --changed`) and is **not a full typecheck substitute**. It is a fixed alias that forwards no arguments, so `pnpm verify:quick -- --base <ref>` does not set the base: supply it via `TRAILSTEP_CHANGED_BASE` or `GITHUB_BASE_REF`, or run the changed lanes directly (`node scripts/changed-lane.ts lint --base <ref>`, `pnpm arch:check --changed --base <ref>`); `arch:check --changed` can also resolve a git upstream/remote default branch, and either half fails closed when no merge base resolves.
- `pnpm verify` is the pre-PR gate and runs cheap checks first, then lint, typecheck, full `arch:check --check`, dead-code gate, and fast tests.
- `pnpm smoke:surface` is self-contained (it runs `pnpm build` then `node scripts/smoke-surface.ts`); direct `node scripts/smoke-surface.ts` requires a prior build and fails loudly when dist artifacts are missing (including `engine/mcp/dist/index.js`). It is not a pre-install utility.
- `pnpm preflight` is the CI-equivalent local check for integration/validator work, not every edit. It includes the lockfile/public-package/local-artifact, lint, typecheck, manifest/skill drift, build, pack dry-run, architecture (full, changed, ratchet), dead-code gate, fast-test and e2e gates. It needs a base ref (`--base <ref>`, `TRAILSTEP_CHANGED_BASE`, or `GITHUB_BASE_REF`), resolves it once to a merge base for the changed/ratchet stages, fails closed without one, and includes `pack:consumer:check` only when `TRAILSTEP_PREFLIGHT_PACK_CONSUMER=1`.

## Environment

- Use Node 24 or newer.
- Use pnpm workspaces; packages live under `engine/*`, `trailleap/*`, and `mountain/*`.
- The intended remote documented by the project is `git@github.com:chily-john/TrailStep.git`.

## Gotchas

- Generated output (`dist/`, `.turbo/`, coverage, package `node_modules/`, `.trailstep/runs/`) is not source of truth.
- Search with `rg` (it respects `.gitignore`); never run `grep -r` / `find` from the repository root — that walks ~150k files in `node_modules/`, `.trailstep/` and generated output, while `rg` sees ~1.2k in under a second. Scope searches to `engine/<pkg>/src` and `mountain/<pkg>/src`.
- The OpenViking workspace is outside the repo at `~/.openviking/data` (configured by `storage.workspace` in `~/.openviking/ov.conf`; there is no repo-relative `data/` directory in this checkout). Its vector collection `~/.openviking/data/vectordb/context` is rebuildable; the sibling `~/.openviking/data/viking` tree is **not** — it holds the file contents and the canonical documentation, which exists only in OpenViking at `viking://resources/trailstep/docs/`. Never delete `<workspace>/viking`. Changing the embedding model or dimension means deleting `<workspace>/vectordb/context` and re-running the reindex (see `OPENVIKING.md`).
- Workspace dependency ranges follow the dependency ladder: same-layer internal `@trailstep/*` links use `workspace:*`; cross-layer links (for example `mountain/*` to engine packages, or the repo root to `@mountain/*`) use `workspace:^`; published `peerDependencies` use caret ranges such as `^x.y.z`. Never pin a workspace dependency to `^x.y.z` in `dependencies`/`devDependencies` — version bumps then desync `pnpm-lock.yaml` and fail CI `pnpm install --frozen-lockfile` with `ERR_PNPM_OUTDATED_LOCKFILE`.
- After editing any `package.json`, run `pnpm install` and commit the updated `pnpm-lock.yaml` — but only regenerate the lockfile on a CLEAN tree (uncommitted manifest edits get baked into it and fail CI `--frozen-lockfile` with `ERR_PNPM_OUTDATED_LOCKFILE`). Verify with `node scripts/check-lockfile-sync.ts` and `pnpm check:public-packages` before pushing.
- New workflows should use the continuation model: `defineWorkflow({ ... start })`, `step(...)`, and `done(...)`; do not expand the older static `steps: []` path.
- Living source and tests are authoritative when package README text or rules drift.
- Branch protection cannot be fully enforced from repository files; GitHub settings must be configured separately.
- Dependency review currently has `continue-on-error: true` intentionally while the project is early.
- Touched-package CI is not implemented; assume all-package checks are the safe validation path.
