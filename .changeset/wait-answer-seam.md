---
"@trailstep/core": minor
"@trailstep/cli": patch
"@trailstep/mcp": patch
---

Wait requests and answers now go through one core seam: `writeWaitRequest` persists `request.json` atomically, `readWaitRequest` safely reads the recorded request and its `outputSchema`, and `persistWaitAnswer` validates the answer against that schema before an atomic write. Both `trailstep answer` and `trst_answer` select their target through `resolveWaitAnswerTarget`, so schema-invalid answers are rejected before any file is written and event-supplied answer paths outside the run directory are refused. The public `writeWaitAnswerFile` helper is removed in favor of `persistWaitAnswer`.
