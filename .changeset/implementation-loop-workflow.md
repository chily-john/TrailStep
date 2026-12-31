---
"@mountain/flows": minor
---

Add the reusable `implementationLoop` workflow (registered id `implementation-loop`) for bounded plan -> plan-review -> implement -> deterministic validate -> review -> bounded fix loops with typed `{ status, summary, findings, checks, changedFiles }` output, runner-provenance validation checks, persisted replay-safe contracts/results, optional `.mountain/` context, observation guidance, and honest blocked status when attempts are exhausted. Integrate the shared observation/use-and-break guidance into `projectReview` and `retro` prompts, and add seed-planting/updating guidance for generic vs project-owned flows, optional contracts, schedules, and promotion boundaries to the README.
