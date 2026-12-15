---
"@trailstep/cli": patch
---

CLI update, workflow-library, notices, and storage-test fixes from the whole-system sweep:

- `trailstep update` re-reads each workflow package's `trailstep.recommendedConfig` after installing updates and drives the prompt/apply decision from the refreshed plan, so a newly published recommendation (including a package's first-ever recommendation) is applied instead of the pre-update version's plan.
- Deprecation scan targets now include directly registered `path#export` workflow files, so `doctor` and `update` preflight scan them.
- Interactive `trailstep workflows` rename and remove now refresh/prune generated `.trailstep/mcp/trst_*.json` tool files.
- `trailstep update --workflow <unknown>` now fails non-zero naming the unknown workflow instead of reporting "No workflow package updates are available."
- `trailstep storage status` and `gc` print archive-manifest corruption warnings to stderr instead of silently dropping unreadable manifests, and storage restore/pin/delete refusals now exit non-zero with a clean CLI message rather than a fatal stack trace.
- `trailstep help` no longer shadows a registered workflow/agent named `help`, and `open` / provider lookups no longer treat `Object.prototype` members (for example `toString`) as configured config entries.
- Storage command tests now cover gc dry-run/apply parity, restore overwrite refusal, pinned-run pin/unpin/delete safety, archived-vs-hot behavior, corrupt manifest warnings, and refusal exit codes.
