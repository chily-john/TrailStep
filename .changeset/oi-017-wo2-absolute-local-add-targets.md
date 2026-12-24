---
"@trailstep/cli": patch
---

Local workflow adds now resolve relative and absolute workflow paths against the invocation cwd at add time and store the absolute path in the registry `targetRef` (preserving any `#export` suffix). This applies to direct workflow files/directories and local directory bundle packages, including global-scope adds; npm/GitHub package specs remain package refs, and bindings recorded before this change with relative paths still resolve against the project or home registry base.
