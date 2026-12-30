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
  "- Validators: run fullGate, realSurface, and generatedSync for the slice or final validation.",
].join("\n");

const COMMAND_NOTES = [
  "Command notes:",
  "- generatedSync is a REGENERATE command that writes tracked generated files; it is not a read-only drift check. Use the project-declared read-only drift check (for example a drift-check script in its guidance) to detect drift.",
  "- realSurface is the declared real-surface command; it may be a self-contained build rather than a full smoke exercise, so run any additional surface checks the project guidance names.",
].join("\n");

/**
 * Renders the `## Project verification contract` prompt block. Always returns
 * the section (including the source line, role guidance and command notes),
 * even when no commands are available.
 */
export function verificationContractSection(contract: ResolvedVerificationContract): string {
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

  sections.push(ROLE_GUIDANCE);
  sections.push(COMMAND_NOTES);
  return sections.join("\n\n");
}
