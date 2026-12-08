---
"@trailstep/core": patch
---

Resume a wait answered on a parallel `.post()` join branch instead of rejecting it.

A post-join wait continued through the single-continuation path was emitted without branch identity, so resume resolved it to `root`, missed the post-join pending wait, and fell into the retry path, failing with `retry_parallel_post_join_unsupported`. Such a wait now resumes through replay: wait events from a resumed post-join branch carry their `branchId`, branch wait metadata is refreshed on resume and park, and `replayToWaitingStep` accepts an explicit pending wait event and branch. Manually retrying a failed post-join branch remains rejected.
