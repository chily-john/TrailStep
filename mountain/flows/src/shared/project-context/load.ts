import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  loadVerificationContract,
  verificationContractSection,
} from "../verification-contract/verification-contract.js";
import {
  type OptionalArchitectureContext,
  type OptionalContextAvailability,
  type OptionalProjectContext,
  type OptionalVerificationContext,
  PROJECT_CONTEXT_LIMITS,
} from "./project-context.types.js";
import {
  type OptionalArchitectureDocument,
  renderDegradedVerificationSection,
  renderOptionalArchitectureSection,
} from "./render.js";

const ARCHITECTURE_DIRECTORY = ".mountain";
const README_PATH = "README.md";
const CHARTER_PATH = "charter.md";
const OPEN_QUESTIONS_PATH = "open-questions.md";
const DECISIONS_DIRECTORY = "decisions";

export interface LoadOptionalProjectContextOptions {
  /** `state.projectCwd`, falling back to `state.executionCwd`; passed in, never read ambiently. */
  readonly projectDirectory: string | undefined;
  readonly stepId: string;
}

/**
 * Loads optional `.mountain/` architecture and verification context for a
 * review/retro prompt. Missing `.mountain/` is `absent`; incomplete or malformed
 * data is `degraded` with bounded notes. Never throws and never fails closed —
 * the orchestrator's fail-closed loaders remain the strict path for workflows
 * that require a charter or verification contract.
 */
export async function loadOptionalProjectContext({
  projectDirectory,
  stepId,
}: LoadOptionalProjectContextOptions): Promise<OptionalProjectContext> {
  const architecture = await loadOptionalArchitecture(projectDirectory);
  const verification = await loadOptionalVerification(projectDirectory, stepId);
  return { architecture, verification };
}

async function loadOptionalArchitecture(
  projectDirectory: string | undefined,
): Promise<OptionalArchitectureContext> {
  if (projectDirectory === undefined || projectDirectory.length === 0) {
    return { availability: "absent" };
  }

  const architectureRoot = join(projectDirectory, ARCHITECTURE_DIRECTORY);
  const notes: string[] = [];
  let degraded = false;

  const readme = await readBounded(join(architectureRoot, README_PATH));
  if (readme.kind === "missing") {
    return { availability: "absent" };
  }
  if (readme.kind === "error") {
    degraded = true;
    addNote(notes, `Unable to read .mountain/${README_PATH} (${readme.errorCode}).`);
    return finishArchitecture([], notes, "degraded");
  }

  const documents: OptionalArchitectureDocument[] = [];
  let totalCharacters = 0;

  const appendDocument = (relativePath: string, content: string): boolean => {
    const bounded = content.slice(0, PROJECT_CONTEXT_LIMITS.maxDocumentCharacters);
    const documentTruncated = bounded.length < content.length;
    const remaining = PROJECT_CONTEXT_LIMITS.maxTotalCharacters - totalCharacters;
    if (remaining <= 0) {
      addNote(
        notes,
        `Architecture context was truncated at the bounded total size before .mountain/${relativePath}.`,
      );
      return false;
    }
    const slice = bounded.slice(0, remaining);
    const totalTruncated = slice.length < bounded.length;
    totalCharacters += slice.length;
    documents.push({ relativePath, content: slice });
    if (documentTruncated) {
      addNote(
        notes,
        `.mountain/${relativePath} was truncated to ${PROJECT_CONTEXT_LIMITS.maxDocumentCharacters} characters.`,
      );
    }
    if (totalTruncated) {
      addNote(
        notes,
        `Architecture context was truncated at ${PROJECT_CONTEXT_LIMITS.maxTotalCharacters} characters.`,
      );
    }
    return !totalTruncated;
  };

  appendDocument(README_PATH, readme.content);

  for (const relativePath of [CHARTER_PATH, OPEN_QUESTIONS_PATH]) {
    const document = await readBounded(join(architectureRoot, relativePath));
    if (document.kind === "ok") {
      appendDocument(relativePath, document.content);
      continue;
    }
    degraded = true;
    addNote(
      notes,
      document.kind === "missing"
        ? `Published architecture document .mountain/${relativePath} is missing.`
        : `Unable to read .mountain/${relativePath} (${document.errorCode}).`,
    );
  }

  const decisions = await readDecisionDocuments(join(architectureRoot, DECISIONS_DIRECTORY), notes);
  if (decisions.degraded) {
    degraded = true;
  }
  for (const decision of decisions.documents) {
    if (!appendDocument(decision.relativePath, decision.content)) {
      break;
    }
  }

  return finishArchitecture(documents, notes, degraded ? "degraded" : "present");
}

async function readDecisionDocuments(
  directory: string,
  notes: string[],
): Promise<{
  readonly documents: readonly OptionalArchitectureDocument[];
  readonly degraded: boolean;
}> {
  let entries: readonly { readonly name: string; readonly isFile: () => boolean }[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      addNote(notes, "Published architecture decisions directory .mountain/decisions/ is missing.");
      return { documents: [], degraded: true };
    }
    addNote(notes, `Unable to read .mountain/decisions/ (${code ?? "unknown"}).`);
    return { documents: [], degraded: true };
  }

  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort();
  if (names.length === 0) {
    addNote(notes, "Published architecture decisions directory contains no decision documents.");
    return { documents: [], degraded: true };
  }
  let degraded = false;
  if (names.length > PROJECT_CONTEXT_LIMITS.maxDecisionFiles) {
    addNote(
      notes,
      `Architecture context included the first ${PROJECT_CONTEXT_LIMITS.maxDecisionFiles} of ${names.length} decision documents.`,
    );
  }
  const documents: OptionalArchitectureDocument[] = [];
  for (const name of names.slice(0, PROJECT_CONTEXT_LIMITS.maxDecisionFiles)) {
    const relativePath = `${DECISIONS_DIRECTORY}/${name}`;
    const document = await readBounded(join(directory, name));
    if (document.kind === "ok") {
      documents.push({ relativePath, content: document.content });
      continue;
    }
    degraded = true;
    addNote(
      notes,
      document.kind === "missing"
        ? `Published architecture document .mountain/${relativePath} is missing.`
        : `Unable to read .mountain/${relativePath} (${document.errorCode}).`,
    );
  }
  return { documents, degraded };
}

function finishArchitecture(
  documents: readonly OptionalArchitectureDocument[],
  notes: readonly string[],
  availability: OptionalContextAvailability,
): OptionalArchitectureContext {
  const boundedNotes = notes.slice(0, PROJECT_CONTEXT_LIMITS.maxNotes);
  const section =
    documents.length > 0 || boundedNotes.length > 0
      ? renderOptionalArchitectureSection(documents, boundedNotes)
      : undefined;
  return {
    availability,
    ...(section === undefined ? {} : { section }),
    ...(boundedNotes.length === 0 ? {} : { notes: boundedNotes }),
  };
}

async function loadOptionalVerification(
  projectDirectory: string | undefined,
  stepId: string,
): Promise<OptionalVerificationContext> {
  try {
    const resolved = await loadVerificationContract({ projectDirectory, stepId });
    if (resolved.ok) {
      const section = verificationContractSection(resolved.contract);
      return {
        availability: resolved.contract.source === "none" ? "absent" : "present",
        contract: resolved.contract,
        section,
      };
    }
    const message = boundNote(resolved.failure.message);
    return {
      availability: "degraded",
      section: renderDegradedVerificationSection({ code: resolved.failure.code, message }),
      notes: [boundNote(`${resolved.failure.code}: ${resolved.failure.message}`)],
    };
  } catch (error) {
    const message = boundNote(error instanceof Error ? error.message : String(error));
    return {
      availability: "degraded",
      section: renderDegradedVerificationSection({
        code: "verification_contract_unavailable",
        message,
      }),
      notes: [boundNote(`verification_contract_unavailable: ${message}`)],
    };
  }
}

type BoundedRead =
  | { readonly kind: "ok"; readonly content: string }
  | { readonly kind: "missing" }
  | { readonly kind: "error"; readonly errorCode: string };

async function readBounded(path: string): Promise<BoundedRead> {
  try {
    const content = await readFile(path, "utf8");
    return { kind: "ok", content };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { kind: "missing" };
    }
    return { kind: "error", errorCode: code ?? "unknown" };
  }
}

function addNote(notes: string[], note: string): void {
  if (notes.length >= PROJECT_CONTEXT_LIMITS.maxNotes) {
    return;
  }
  notes.push(boundNote(note));
}

function boundNote(note: string): string {
  return note.length > PROJECT_CONTEXT_LIMITS.maxNoteLength
    ? note.slice(0, PROJECT_CONTEXT_LIMITS.maxNoteLength)
    : note;
}
