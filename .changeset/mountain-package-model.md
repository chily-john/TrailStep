---
"@mountain/arch": minor
"@mountain/policy": minor
---

`@mountain/policy` adds an optional declarative `packageModel` listing canonical project-root-relative package roots, each matched to a declared tree, validated fail-closed with structured manifest problems (shape, canonical path, duplicate, tree membership, and `package.json` manifest checks). Generic tree analysis no longer discovers packages from `pnpm-workspace.yaml`, workspace globs or `package.json`, so arbitrary single-tree roots and multi-tree package-free projects analyze without package assumptions. `@mountain/policy` exports the `PackageModel` type and `packageModelRoots` reader. `@mountain/arch` runs `G9` and supplies declared package roots to consumer repo rules only when a package model is declared, skipping cleanly otherwise; TrailStep's manifest declares its 16 package roots.
