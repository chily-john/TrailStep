# @trailstep/dashboard

`@trailstep/dashboard` is a private workspace package: it is not published to npm.

It contains a Svelte/Vite observability UI for local TrailStep run artifacts under `.trailstep/runs`. It reads the same project-scope run root and core run summaries as the CLI, lists non-archived runs, and streams a selected run's event trail in the browser as a read-only viewer.

## Run locally

There is no `dev` script in this package; run the Vite dev server directly from the repository root with the package's installed Vite:

```bash
pnpm install
pnpm --filter @trailstep/dashboard exec vite
```

Open the printed local URL (Vite defaults to `http://localhost:5173/`). The package's `vite.config.ts` mounts the local dashboard API on the dev server:

- `GET /api/trailstep/runs` lists non-archived local runs.
- `GET /api/trailstep/runs/<runId>/events/stream` streams one run's events.

The server resolves the project root through `resolveProjectScope`, starting from the package's launch directory, so launched from this repository it shows this checkout's `.trailstep/runs`. Set `TRAILSTEP_PROJECT_ROOT` to point at another project checkout.

To build the production bundle or run the package tests:

```bash
pnpm --filter @trailstep/dashboard build
pnpm --filter @trailstep/dashboard test:fast
```

For the current public workflow experience, start with the root [README](../../README.md) and [Getting started](https://github.com/chily-john/trailstep/blob/main/packages/cli/README.md).
