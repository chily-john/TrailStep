---
"@trailstep/core": patch
"@trailstep/cli": patch
"@trailstep/mcp": patch
"@mountain/flows": patch
---

Live-validation defect fixes across the run-state classifier, CLI/MCP surfaces and flows:

- Blocked outcomes are now reported through summaries and the status contract row instead of being dropped.
- Runs with large trails and a live lock are classified correctly, and root workflowId is recovered from the head of the trail.
- Workflow input templates and `exampleInput` now emit required-only, schema-valid values.
- Wait answer hints are schema-valid and shell-quoted safely.
- Machine-mode provider runs capture stderr and mirror it to the human stream, while machine warnings stay quiet.
- Unknown workflow refs matched by the hash grammar now return workflow suggestions and input-template recovery hints.
- The orchestrator description ref now resolves against the published architecture set.
