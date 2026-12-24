---
"@trailstep/cli": patch
---

Install and refresh packaged TrailStep skills only for detected supported coding agents instead of passing `--agent *`; when no supported agents are detected, skip spawning the skills CLI with a warning and leave skill installation markers unchanged.
