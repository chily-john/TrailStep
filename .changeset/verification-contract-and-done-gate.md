---
"@mountain/flows": minor
---

Add the project verification contract loop: `orchestrator` resolves `.mountain/verification.json` (with a generic root `package.json` script fallback and fail-closed typed validation) after the architecture charter, renders a `## Project verification contract` section into the conductor prompt, forwards it as the new optional `verification` input to every dispatched `agentCell`, and persists the resolved contract and section so resume/replay never re-reads `.mountain/`. `agentCell` also declares optional bounded `findings` and `checks` output arrays.
