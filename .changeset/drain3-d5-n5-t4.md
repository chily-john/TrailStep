---
"@trailstep/create-flows": patch
---

Implementation-flow prompts now carry the regenerated architecture rule section: `N-5` is listed as a strict rule with its one-writer-per-durable-fact fix recipe, and the removed `T-4` report-only rule is no longer part of the rule set. The private `factory/arch` checker also removed T-4, promoted N-5 to strict, and added shared prompt-record and step-output writer seams in core; no public API or runtime behavior changed. N-5's artifact-literal heuristic now skips only dot-leading suffix fragments (so bare filenames still flag) and a committed `--changed` test seeds a duplicate-writer fact to pin its blocking behaviour.
