---
"@mountain/arch": minor
"@mountain/policy": minor
---

`@mountain/arch` now publishes the `mountain-arch` CLI bin from its built `dist/` entrypoint, and the generic CLI resolves its project config by walking up from the invocation cwd for `.mountain/arch.manifest.json` with explicit `--root <dir>`, `--config-dir <name>` and `--manifest <path>` overrides. `@mountain/policy` exports `resolveArchProjectLocation` and accepts an explicit manifest path in `loadArchRegistry`; the generic CLI needs no `pnpm-workspace.yaml`, root `package.json` or git for report/check, and default generated artifacts live under `.mountain/arch/`.
