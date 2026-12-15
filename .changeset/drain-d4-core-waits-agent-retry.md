---
"@trailstep/core": patch
---

Wait ids that collide with `Object.prototype` keys (for example `toString` or `constructor`) are now treated as ordinary wait ids: they park until answered and only resolve from a recorded wait output instead of being silently satisfied by inherited properties.

`step(...).do(...).wait(...)` is now rejected at compile time because `FluentStepFactory` no longer type-declares `wait`, and still throws `WaitAfterDoError` at authoring time as a runtime guard instead of parking a durable run that every later continue refuses; the runtime step-phase check rejects a hand-built wait phase after a do phase before emitting `wait.started`.

When every working-agent target is exhausted, the aggregate `agent_target_exhausted` failure now carries `retryable: true` if the final target failure was transient (rate limit, timeout, unavailable provider, spawn error, or other canonical transient code), so automatic step retry triggers for transient provider failures while deterministic failures still fail on the first attempt. The inner per-target spawn retry loop runs only on a step's first attempt; later automatic step retry rounds dispatch each target once, so the layers do not multiply: a transient target is dispatched at most `spawnRetry.maxAttempts + (retry.maxAttempts - 1)` times (defaults: 4 + (2 - 1) = 5, not 4 × 2 = 8).

Workflow working and interactive agent steps now resolve providers registered under the unified `providers` map even for `legacy-custom-provider` registrations without a matching `customProviders` entry (for example after `trailstep providers migrate`), as well as package providers. Manifest interactive launches now use `manifest.interactive.args` as the default argv and apply the manifest's string env values instead of always launching with only the prompt.
