---
"@trailstep/mcp": patch
---

Fix the `trst_run_workflow` input transport defect found by the bug hunt.

Workflow input is now staged to a private temporary file and passed to the CLI via `--input-file` instead of an inline `--input` argv entry. Payloads larger than the platform's per-argument ceiling (about 131 KB on Linux) previously made Node throw `spawn E2BIG` synchronously before the documented failure path; they now start normally, with no practical input-size ceiling. The staged file is created outside the run directory (0700 directory, 0600 file), passed as an absolute path, and removed once the run materializes, the child exits, or verification gives up.

A synchronous spawn throw is converted into the documented `{ status: "failed", error: { code, message } }` result instead of rejecting with a raw error. A spawn that never happened reports neither `runId` nor `runDir`. Every `status: "failed"` result now carries `error.code` and `error.message` instead of a bare error string.
