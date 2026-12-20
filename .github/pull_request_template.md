## Summary

- 

## Implementation checklist

- [ ] Tests were added or updated for the behavior changed by this PR.
- [ ] Documentation was added or updated when user-facing behavior changed (package READMEs or canonical OpenViking docs; no in-repo `docs/` or `examples/` directory).
- [ ] Non-goals are called out so reviewers can distinguish intentional scope limits from omissions.
- [ ] Package/build impact was checked, including workspace scripts and generated artifacts where relevant.

## Validation

- [ ] `pnpm verify` (lint, typecheck, `arch:check --check`, `check:dead-code:gate`, `check:lockfile-sync`, `check:public-packages`, `check-local-artifact-ignore.ts`, `test:fast`)
- [ ] `pnpm test`
- [ ] `pnpm build`
