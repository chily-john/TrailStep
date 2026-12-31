import {
  type ResolvedVerificationContract,
  VERIFICATION_COMMAND_KEYS,
  type VerificationContractSource,
} from "./verification-contract.types.js";

const SOURCE_DETAIL: Readonly<Record<VerificationContractSource, string>> = {
  file: ".mountain/verification.json",
  package_json_fallback: "root package.json scripts",
  none: "no .mountain/verification.json and no matching root package.json scripts",
};

const ROLE_GUIDANCE = [
  "Role guidance:",
  "- Implementers: run the edit loop and focused tests for the files you changed; do not run the full gate by default.",
  "- Reviewers: verify the recorded evidence and claims; do not replace deterministic validation.",
  "- Validators: run fullGate and realSurface as verification; generatedSync is regenerate-only and is not validator verification.",
  "- Structural done gate: only fresh reviewer evidence plus fresh runner verify evidence (or a fresh granted typed owner waiver) satisfies completed done; validator and real-surface observation are prompt guidance, not an enforced gate basis, unless an owner decision later wires them in.",
].join("\n");

const COMMAND_NOTES = [
  "Command notes:",
  "- generatedSync is a REGENERATE command that writes tracked generated files; it is not a read-only drift check and is excluded from deterministic verify. Use the project-declared read-only drift check (for example a drift-check script in its guidance) to detect drift.",
  "- realSurface is the declared real-surface command; the package.json fallback only synthesizes smoke or test:e2e and never build, and realSurface may still be a self-contained build rather than a full smoke exercise, so run any additional surface checks the project guidance names.",
].join("\n");

const READONLY_NOTE =
  "Read-only context (read-only rendering mode): this review/retro does not run or gate on these verification commands. This project verification contract is provided for observation and gap reporting only.";

/**
 * Renders the `## Project verification contract` prompt block. Working mode
 * includes role guidance (including the structural done-gate boundary and the
 * regenerate-only writing key) and command notes; read-only mode is the
 * read-only rendering mode: it omits implementer and validator imperative role
 * guidance and states that review/retro does not run or gate on the listed
 * commands. Always returns the section even when no commands are available.
 */
export function verificationContractSection(
  contract: ResolvedVerificationContract,
  mode: "working" | "readonly" = "working",
): string {
  const sections: string[] = [
    "## Project verification contract",
    `Source: ${contract.source} (${SOURCE_DETAIL[contract.source]})`,
  ];

  const commandLines = VERIFICATION_COMMAND_KEYS.flatMap((key) => {
    const command = contract.commands[key];
    return command === undefined ? [] : [`- ${key}: \`${command}\``];
  });

  if (commandLines.length > 0) {
    sections.push(commandLines.join("\n"));
  } else {
    sections.push(
      "No verification commands are available for this project. Verification requirements are unspecified; report that gap instead of inventing commands.",
    );
  }

  const guidance = contract.guidance?.trim();
  if (guidance !== undefined && guidance.length > 0) {
    sections.push(`Guidance:\n${guidance}`);
  }

  if (mode === "working") {
    sections.push(ROLE_GUIDANCE);
    sections.push(COMMAND_NOTES);
  } else {
    sections.push(READONLY_NOTE);
  }
  return sections.join("\n\n");
}
