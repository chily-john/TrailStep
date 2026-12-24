---
"@mountain/arch": minor
"@mountain/policy": minor
---

`@mountain/arch` now publishes the `mountain-arch` CLI bin from its built `dist/` entrypoint, and the generic CLI resolves its project config by walking up from the invocation cwd for `.mountain/arch.manifest.json` with explicit `--root <dir>`, `--config-dir <name>` and `--manifest <path>` overrides. `@mountain/policy` exports `resolveArchProjectLocation` (with `ArchProjectLocation`/`ResolveArchProjectOptions` also re-exported by `@mountain/arch`) and accepts an explicit `manifestPath` in `loadArchRegistry`; the generic CLI needs no `pnpm-workspace.yaml`, root `package.json` or git for report/check, and default generated artifacts live under `.mountain/arch/`. Relative `--manifest` paths resolve against `--root` when given (otherwise the invocation cwd), `--ratchet` loads the base worktree policy from the same manifest override location (including root-level manifests and custom `--config-dir`), and the default scorecard path stays under `<project>/.mountain/arch/` when `--config-dir` relocates config discovery.
