# Documentation

The canonical TrailStep documentation does not live in this repository. It is
stored in OpenViking at:

```text
viking://resources/trailstep/docs/
```

This directory therefore contains pointers only:

- `README.md` (this file) — where the canonical docs live and how to pull them.
- `openviking-setup.md` — the committed setup guide for the local OpenViking
  index (kept in-repo by design).

## Canonical OpenViking doc URIs

What is actually in the store today:

| Area | Canonical OpenViking URI |
| --- | --- |
| This pointer file | `viking://resources/trailstep/docs/README.md` |
| OpenViking setup guide | `viking://resources/trailstep/docs/openviking-setup.md` (also committed in-repo as `docs/openviking-setup.md`) |
| Factory maintenance | `viking://resources/trailstep/docs/factory-maintenance/` (run-state contract, watch/attention contract, durability plan, D5–D6 design, A1 evidence contract, handoffs) |
| Architecture program roadmap | `viking://resources/trailstep/docs/architecture/program-roadmap.md` (official phase order, gates, phase status, open ordering amendments) |

## Docs that are not in the store

`architecture.md`, `authoring-workflows.md`, `cli-reference.md`,
`delegate-reliability-writeup.md`, `generated-skills.md`, `getting-started.md`,
`scopes-and-config.md` and `design/parallel-tracks.md` were removed from this
repository in `81a4942` when documentation moved into OpenViking.

They are **not present in the store today**, so their URIs were removed from
the table above rather than left pointing at nothing. They are recoverable from
git history at the commit before the deletion:

```bash
git show 81a4942^:docs/getting-started.md > /tmp/getting-started.md
ov add-resource /tmp/getting-started.md --to viking://resources/trailstep/docs --wait
```

Note that `scripts/refresh-openviking-index.sh --restore-docs` reads
`git show HEAD:docs/<file>`, and `HEAD` no longer contains these files — use
`81a4942^` explicitly until the docs are restored.

## Pulling the canonical docs

If the repo has not been indexed on this machine yet (or the index is stale),
(re)build it from a `pi` agent session:

```text
openviking_add_resource  path = <repo root>,  to = viking://resources/trailstep
```

or from the CLI:

```bash
ov add-resource <repo root> --to viking://resources/trailstep --wait \
  --ignore-dirs "node_modules,dist,.git,.turbo,.trailstep,coverage,.next,.claude,.agents,.pi,.tmp,data,agent"
```

> **Symlink trap (known issue):** a repo-root import fails with an
> `IO Error` when it walks the `.claude` / `.agents` / `.pi` directories,
> because those can be symlinks into the user's agent configuration. Always
> keep them in `--ignore-dirs`.

> **Wipe hazard (important):** OpenViking's sync-to-existing behaviour
> *deletes* entries that are absent from the source. The canonical docs live
> in OpenViking, while the in-repo `docs/` directory only holds pointers, so
> importing `./docs` into `viking://resources/trailstep/docs` would **wipe
> the canonical documentation**. Never sync the in-repo `./docs` directory
> into the canonical docs URI. `scripts/refresh-openviking-index.sh` only
> syncs code trees (`packages/*`, `scripts`, `.github`, `.changeset`,
> `AGENTS.md`) and refuses to touch the docs URI.

If the canonical docs were wiped by a bad import, restore them from git
history:

```bash
scripts/refresh-openviking-index.sh --restore-docs
```

which does, for every doc file present in git history:

```bash
git show HEAD:docs/<file> > <tmpdir>/<file>
ov add-resource <tmpdir> --to viking://resources/trailstep/docs --wait
```

Then browse `viking://resources/trailstep/docs/` with the OpenViking tools:

- `openviking_list` / `openviking_tree` — see the doc tree
- `openviking_read` — read a doc (large docs are split into section files,
  e.g. `docs/cli-reference/CLI_reference/MCP_server.md`)
- `openviking_search` / `openviking_find` — semantic discovery
- `openviking_grep` — exact-text matches

Package-level READMEs (`packages/*/README.md`) remain in the repo: they ship
to npm and are not documentation duplication.

Do not add new documentation files here; write them into
`viking://resources/trailstep/docs/` instead.
