// Front door for the `add` command: its argv parser, the command object the
// registry dispatches to, and the dry-run entry point it calls.
export { addCommand } from "./add-command.js";
export { parseAddCommandArgs } from "./argv.js";
