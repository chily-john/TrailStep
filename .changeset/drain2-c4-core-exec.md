---
"@trailstep/core": patch
---

Core execution fixes from the whole-system sweep:

- Working-agent spawn failures now record the OS errno on `agent_provider_spawn_error` details (`spawnErrorCode`), so resource-exhausted spawn errors (`EAGAIN`, `EMFILE`, `ENFILE`, `ENOMEM`) reach the existing same-target backoff retry. Deterministic spawn errors such as `ENOENT` remain non-retryable.
- Adapter agent steps receive the outer step cancellation/timeout signal, reject promptly when it aborts, ignore late `submit_output` calls, report workflow cancellation instead of running past it, keep a timeout verdict when a cooperative adapter resolves on abort, and never invoke the adapter for a pre-aborted signal.
- Legacy `customProviders.<name>.env` and `.cwd` are applied to workflow working-agent and interactive-step child processes (env merged over the inherited environment, cwd resolved against the step execution cwd), matching standalone interactive launches.
