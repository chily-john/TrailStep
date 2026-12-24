---
"@trailstep/cli": patch
---

Global-scope pi MCP registration now resolves its config path from the injected `homeDir` through the shared scope layout instead of the ambient home directory. `PI_CODING_AGENT_DIR` still takes precedence when set, and project/local scope continues to write `<projectRoot>/.pi/mcp.json`.
