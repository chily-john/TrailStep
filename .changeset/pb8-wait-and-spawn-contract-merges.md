---
"@trailstep/core": patch
"@trailstep/cli": patch
---

Give the durable wait record and the CLI spawn outcome one declaration each, and collapse five
duplicate-shape pairs.

`WaitResultDetails` (the public wait record a `waiting` result carries) is now the wait protocol's
`WaitingWait` under its published name, and the private `InvocationWait` copy is gone; the runtime's
waiting invocation carries `WaitingWait` directly. No public name or structural shape changed, and a
persisted wait round-trips through `branches/<branchId>.json` with the same record.

The CLI's MCP registration spawn request/result are the `command-contract` package command
request/result (`PackageCommandRequest` / `PackageCommandResult`) under the names the registration
flow reads them by. Registration already tolerated a missing `stderr`, so the seam behaves exactly
as before; doctor's private `ArchCheckOutcome` keeps its own stricter shape because it is not a
package command and the gate does not report it.
