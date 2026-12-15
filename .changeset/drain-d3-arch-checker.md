---
"@trailstep/create-flows": patch
---

Refresh the generated architecture-rules prompt guidance so it names the blocking `pnpm arch:check --check` arm as the `pnpm verify` gate, matching the root verify script. The generated architecture skill's state contract now also states that `pnpm verify` composes the blocking `--check` arm and `pnpm verify:quick` composes the blocking `--changed` scope.
