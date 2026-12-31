---
"@trailstep/cli": patch
---

`trailstep init` now supports `--yes` for non-interactive setup and requires it when prompts are unavailable (for example when stdin is not a TTY). With `--yes`, scope defaults to `local`, one default agent is configured from the official `@trailstep/provider-claude` package with provider-default model and thinking, skill installation is skipped unless `--install-skill` is passed, storage lifecycle defaults are written as before, and MCP registration uses the headless manual-command path instead of prompting.

`main()` now creates terminal prompts only when stdin is a TTY (or an injectable `stdin.isTTY` is true); explicit `prompts` injection still wins, and explicit `prompts: undefined` keeps headless behavior.
