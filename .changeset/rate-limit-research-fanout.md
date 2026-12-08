---
"@trailstep/core": patch
"@trailstep/create-flows": patch
---

Treat provider rate limits as transient and keep research siblings when one branch fails.

`@trailstep/core`: a provider CLI can exit `0` and still answer with a rate limit (pi writes a JSONL transcript whose final message has `stopReason: "error"` and a `429 … rate_limit_error`; Claude writes `is_error: true`). That answer used to be parsed as step output, so a transient limit surfaced as "failed output validation after 3 format attempts" and then `agent_target_exhausted`, burning every target. Working-agent output is now scanned narrowly for a provider error marker plus a rate-limit token, and a match is reported as `agent_provider_failed` with `details.rateLimited` and a message that names the limit. The format phase retries the same session with the existing bounded `spawnRetry` backoff without consuming a validation attempt or rewriting the repair prompt; a rate-limited work phase is retried on the same target with backoff; a persistent limit fails with a clear message and `agent_target_exhausted` now includes the last failure's code and message. `agent.attemptFailed` payloads and `attempts.json` records carry `rateLimited` for auditability.

Parallel nodes returned from a step now keep their `options`: previously `failurePolicy: "all-settled"` (and any concurrency hint) returned from a step's `.do()` was silently dropped, so the join failed fast.

`@trailstep/create-flows`: `architectureCharter` fans out one research branch per blocking evidence-answerable question with `failurePolicy: "all-settled"` (no fixed concurrency cap), so one failing or rate-limited branch no longer discards successful siblings or stops the run before `compile-research`. Compile keeps the resolved sibling answers and turns a blocking evidence question whose branch failed into a human confirmation question, carrying the branch's failure reason; the run therefore routes to discovery instead of skipping past an unanswered blocker. Unanswered non-blocking evidence questions stay open as before.
