## Architecture gate (mechanical rules)

These rules are the universal method. This project's `.mountain/README.md` owns how they
apply here and its gate commands, when they differ from the TrailStep examples below.

### Commands

- `pnpm arch:check --changed` — the fast gate: checks only the files this change touches.
- `pnpm arch:check --check` — the full-tree gate: exits 1 on any strict violation; regenerate generated artifacts with `pnpm arch:sync`.
- `pnpm arch:explain <rule>` — one rule's severity, anchor and fix recipe.
- `pnpm verify:quick` — changed-file lint plus `arch:check --changed`; fixed alias that forwards no `--base` (set `TRAILSTEP_CHANGED_BASE`/`GITHUB_BASE_REF` or run the changed-lane/arch commands directly); not a typecheck substitute.
- `pnpm verify` — the full gate (lint, typecheck, `arch:check --check`, package checks, fast tests); run it before done.

### Strict rules (these block)

- `G1` — Break the cycle: remove the edge that closes the loop, or move the shared shape to the lower-ranked group or nearest common ancestor.
- `G2` — Remove the upward edge; if a lower rank needs the shape, it belongs at rank 0 (`json` or `contracts`).
- `G4` — Move the shared behavior to the parent as its own capability, or expose it through the owner's front door; G4 applies only to folders below a group root (top-level groups are G2/G3/G8 cases), and a parent barrel is not a remedy.
- `G5` — Split the folder by flow until it has at most 8 logical children (owner folder) or 12 (band root); colocated tests never count.
- `G8` — Import the owner's front door (`<owner>.ts`, or `<owner>.types.ts` for a declared type-only family), not a private sibling.
- `G9` — Make every package dependency point to a strictly lower tree layer, import only the package root, and declare every workspace package the source imports.
- `S-5` — Rename the folder for its capability, adapter, dependency layer, or store; `utils`/`helpers`/`common`/`misc`/`lib` are banned.
- `S-6` — Move the shared shape into `internal/`; `api/` may import `internal/`, never the reverse.
- `S-9` — Fold the single-child folder up unless its name carries a real distinction.
- `V-4` — Create the missing folder and move the three same-prefix files into it.
- `V-6` — Add `<folder>/<folder>.ts` (or a declared `<folder>.types.ts`) as the folder's front door.
- `V-6b` — Declare the folder's public surface in its door, or delete the placeholder door: a door that only re-exports from outside its folder owns nothing.
- `N-1` — Rename the file to kebab-case and replace `types.ts`/`helpers.ts`/`constants.ts`/`utils.ts`/`index.ts` with an owner-named front door.
- `N-3` — Move the concept's declaration and constructor into its one roster owner and import it; delete the second contract or point it at the owner.
- `N-4` — Rename the folder for the capability it owns, or declare the name deliberately with a finding id and an expiry.
- `N-5` — Declare one writer and at least one reader for every durable fact; give each durable artifact exactly one fact and split directory facts into per-file facts.
- `M-6` — Pass the filesystem, clock, cwd, env, spawn, exit, or stdio in as a parameter instead of reading it ambiently.
- `T-1` — Move the test beside its unit as `foo.test.ts`, or move a cross-cutting test to `<package-root>/test/` per T-2.
- `T-2` — Move CLI/MCP/end-to-end tests to `<package-root>/test/`; there is no third location.
- `T-3` — Assert the production behavior the test claims to prove (or delete the placeholder and cite the test that does), and exercise a production module.
- `R-package-exports` — Expose only the package root through package.json#exports, or record a reviewed exemption in the policy pack.
- `R-package-tsconfig` — Restore the package tsconfig shape (rootDir src, outDir dist, extends tsconfig.base.json, no reach-in compiler options).
- `R-preinstall-scripts` — Keep scripts/ to TypeScript and shell entry points with no runtime relative imports.
- `R-turbo-cache-inputs` — List tsconfig.base.json in turbo.json globalDependencies so cache keys include the base config.
- `R-lint-entrypoint` — Keep one root biome check . invocation and no per-package or turbo lint tasks.

### Budgets

- Owner folder: 8 logical children (production files and subfolders; colocated tests never count).
- Band root: 12 logical children.
- File: 600 lines.

Report-only and review-set rules stay visible in the report but never block; severity lives in
the manifest, never in a flag. Normative source: `viking://resources/trailstep/docs/architecture/codebase-architecture.md` — read it; never restate it.
