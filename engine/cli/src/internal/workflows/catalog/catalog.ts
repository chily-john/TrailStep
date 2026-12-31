import {
  type authoring,
  isPlainObject,
  normalizeWorkflowTags,
  schemaExampleForSchema,
} from "@trailstep/core";

import { CliUsageError } from "../../command-contract/command-contract.js";
import { inputTemplateForWorkflow, workflowInputValidator } from "../../commands/input/input.js";
import { SAVED_FLOW_REF_PREFIX } from "../reference/reference.js";
import {
  listRegisteredWorkflowEntries,
  type RegisteredWorkflowEntry,
} from "../registry/registry.js";
import {
  isWorkflowNotFoundError,
  type ResolveWorkflowReferenceOptions,
  resolveWorkflowReference,
  WorkflowResolutionError,
  workflowNotFoundCommandError,
} from "../resolution/resolution.js";
import {
  assertNoSavedFlowCycles,
  listSavedFlows,
  type SavedFlowStoreEntry,
} from "../saved-flows/saved-flows.js";

type Workflow = authoring.Workflow<Record<string, unknown>, Record<string, unknown>>;

/** Default page size for `workflows list`; normal catalogs fit in one page. */
const DEFAULT_WORKFLOW_LIST_LIMIT = 100;

type WorkflowListDetail = "brief" | "full";

export interface WorkflowListEntry {
  readonly ref: string;
  readonly name: string;
  readonly description: string;
  readonly tags?: readonly string[];
  readonly hasInputs: boolean;
  readonly requiredInputs?: readonly string[];
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly exampleInput?: Record<string, unknown>;
}

export interface WorkflowListPayload {
  readonly workflows: readonly WorkflowListEntry[];
  readonly nextCursor: string | null;
}

type WorkflowCatalogLocation = ResolveWorkflowReferenceOptions;

export type ListWorkflowCatalogOptions = ResolveWorkflowReferenceOptions & {
  readonly query?: string;
  readonly tag?: string;
  readonly limit?: string | number;
  readonly cursor?: string;
  readonly detail?: string;
};

export type DescribeWorkflowOptions = ResolveWorkflowReferenceOptions & {
  readonly ref: string;
};

type InputMetadata =
  | { readonly hasInputs: false }
  | {
      readonly hasInputs: true;
      readonly requiredInputs: readonly string[];
      readonly inputSchema: Readonly<Record<string, unknown>>;
      readonly exampleInput: Record<string, unknown>;
    };

/**
 * Reads the layered local/project/global registry and returns the canonical
 * refs that resolution would actually select, sorted deterministically by ref.
 * Local overrides project for the same ref; project namespaces shadow global
 * namespaces as a whole; project/global reserved namespaces stay in their own
 * layer, mirroring `lookupRegisteredWorkflowTarget`.
 */
async function registeredWorkflowRefs(
  location: WorkflowCatalogLocation,
): Promise<readonly string[]> {
  const entries = await listRegisteredWorkflowEntries({
    projectRoot: location.projectRoot,
    homeDir: location.homeDir,
  });

  const references = new Map<string, RegisteredWorkflowEntry>();
  const projectNamespaces = new Set<string>();
  const globalEntries: RegisteredWorkflowEntry[] = [];

  for (const entry of entries) {
    if (entry.scope === "global") {
      globalEntries.push(entry);
      continue;
    }
    if (entry.namespace === "global") {
      continue;
    }
    projectNamespaces.add(entry.namespace);
    const ref = `${entry.namespace}/${entry.name}`;
    // listRegisteredWorkflowEntries reads local before project, so keeping the
    // first entry preserves local > project precedence.
    if (!references.has(ref)) {
      references.set(ref, entry);
    }
  }

  for (const entry of globalEntries) {
    if (entry.namespace === "project") {
      continue;
    }
    if (entry.namespace !== "global" && projectNamespaces.has(entry.namespace)) {
      continue;
    }
    const ref = `${entry.namespace}/${entry.name}`;
    if (!references.has(ref)) {
      references.set(ref, entry);
    }
  }

  return [...references.keys()].sort(compareRefs);
}

function compareRefs(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function deriveInputMetadata(workflow: Workflow): InputMetadata {
  const validator = workflowInputValidator(workflow);
  if (validator === undefined) {
    return { hasInputs: false };
  }
  return inputMetadataFromSchema(validator.jsonSchema, inputTemplateForWorkflow(workflow));
}

function inputMetadataFromSchema(
  jsonSchema: Readonly<Record<string, unknown>>,
  exampleInput: Record<string, unknown>,
): InputMetadata {
  const properties = isPlainObject(jsonSchema.properties) ? jsonSchema.properties : undefined;
  if (properties === undefined || Object.keys(properties).length === 0) {
    return { hasInputs: false };
  }

  const required = Array.isArray(jsonSchema.required)
    ? jsonSchema.required.filter((value): value is string => typeof value === "string")
    : [];
  return {
    hasInputs: true,
    requiredInputs: required,
    inputSchema: jsonSchema,
    exampleInput,
  };
}

function deriveSavedInputMetadata(descriptor: SavedFlowStoreEntry["descriptor"]): InputMetadata {
  if (descriptor.inputSchema === undefined) {
    return { hasInputs: false };
  }
  const template = schemaExampleForSchema(descriptor.inputSchema) ?? {};
  return inputMetadataFromSchema(descriptor.inputSchema, template);
}

function buildWorkflowEntry(
  ref: string,
  workflow: Workflow,
  detail: WorkflowListDetail,
  displayName?: string,
): WorkflowListEntry {
  const description = typeof workflow.description === "string" ? workflow.description : "";
  const tags = normalizeWorkflowTags(workflow.tags);
  const input = deriveInputMetadata(workflow);

  const entry: {
    ref: string;
    name: string;
    description: string;
    tags?: readonly string[];
    hasInputs: boolean;
    requiredInputs?: readonly string[];
    inputSchema?: Readonly<Record<string, unknown>>;
    exampleInput?: Record<string, unknown>;
  } = {
    ref,
    name: displayName ?? workflow.id,
    description,
    ...(tags.length > 0 ? { tags } : {}),
    hasInputs: input.hasInputs,
  };

  if (input.hasInputs) {
    entry.requiredInputs = input.requiredInputs;
    if (detail === "full") {
      entry.inputSchema = input.inputSchema;
      entry.exampleInput = input.exampleInput;
    }
  }

  return entry;
}

function buildSavedFlowEntry(
  entry: SavedFlowStoreEntry,
  detail: WorkflowListDetail,
): WorkflowListEntry {
  const input = deriveSavedInputMetadata(entry.descriptor);
  const built: {
    ref: string;
    name: string;
    description: string;
    hasInputs: boolean;
    requiredInputs?: readonly string[];
    inputSchema?: Readonly<Record<string, unknown>>;
    exampleInput?: Record<string, unknown>;
  } = {
    ref: `${SAVED_FLOW_REF_PREFIX}${entry.name}`,
    name: entry.name,
    description: entry.descriptor.description,
    hasInputs: input.hasInputs,
  };
  if (input.hasInputs) {
    built.requiredInputs = input.requiredInputs;
    if (detail === "full") {
      built.inputSchema = input.inputSchema;
      built.exampleInput = input.exampleInput;
    }
  }
  return built;
}

async function savedFlowCatalogEntries(
  projectRoot: string,
  detail: WorkflowListDetail,
): Promise<readonly WorkflowListEntry[]> {
  const entries = await listSavedFlows(projectRoot);
  if (entries.length === 0) {
    return [];
  }
  assertNoSavedFlowCycles(new Map(entries.map((entry) => [entry.name, entry.descriptor] as const)));
  return entries.map((entry) => buildSavedFlowEntry(entry, detail));
}

function parseDetail(raw: string | undefined): WorkflowListDetail {
  if (raw === undefined) {
    return "brief";
  }
  if (raw === "brief" || raw === "full") {
    return raw;
  }
  throw new CliUsageError(`Invalid --detail: ${raw}. Use brief or full.`);
}

function parseQueryTokens(raw: string | undefined): readonly string[] {
  if (raw === undefined) {
    return [];
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CliUsageError("Invalid --query: value must not be blank.");
  }
  return trimmed.toLowerCase().split(/\s+/u);
}

function parseTagFilter(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const [normalized] = normalizeWorkflowTags([raw]);
  if (normalized === undefined) {
    throw new CliUsageError("Invalid --tag: value must not be blank.");
  }
  return normalized;
}

function parseLimit(raw: string | number | undefined): number {
  if (raw === undefined) {
    return DEFAULT_WORKFLOW_LIST_LIMIT;
  }
  if (typeof raw === "number") {
    if (Number.isSafeInteger(raw) && raw > 0) {
      return raw;
    }
    throw new CliUsageError(`Invalid --limit: ${raw}. Use a positive integer.`);
  }
  if (/^[1-9]\d*$/u.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  throw new CliUsageError(`Invalid --limit: ${raw}. Use a positive integer.`);
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ v: 1, offset }), "utf8").toString("base64url");
}

function parseCursor(raw: string | undefined): number {
  if (raw === undefined) {
    return 0;
  }
  const invalid = (): never => {
    throw new CliUsageError(
      `Invalid --cursor: ${raw}. Pass the nextCursor value from a previous workflows list result.`,
    );
  };
  if (!/^[A-Za-z0-9_-]+$/u.test(raw)) {
    invalid();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
  } catch {
    return invalid();
  }
  if (!isPlainObject(parsed)) {
    return invalid();
  }
  const version = parsed.v;
  const offset = parsed.offset;
  if (
    version !== 1 ||
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    encodeCursor(offset) !== raw
  ) {
    return invalid();
  }
  return offset;
}

function matchesQuery(entry: WorkflowListEntry, tokens: readonly string[]): boolean {
  if (tokens.length === 0) {
    return true;
  }
  const haystack = [entry.ref, entry.name, entry.description, ...(entry.tags ?? [])]
    .join("\n")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function matchesTag(entry: WorkflowListEntry, tag: string | undefined): boolean {
  if (tag === undefined) {
    return true;
  }
  return (entry.tags ?? []).includes(tag);
}

/**
 * Discovery catalog read/query/filter/pagination/detail in one seam.
 * Registered workflows only; entries whose target cannot resolve are skipped so
 * one stale registration never breaks the catalog.
 */
export async function listWorkflowCatalog(
  options: ListWorkflowCatalogOptions,
): Promise<WorkflowListPayload> {
  const detail = parseDetail(options.detail);
  const queryTokens = parseQueryTokens(options.query);
  const tag = parseTagFilter(options.tag);
  const limit = parseLimit(options.limit);
  const offset = parseCursor(options.cursor);
  const resolveOptions: ResolveWorkflowReferenceOptions = options;

  const refs = await registeredWorkflowRefs(options);
  const matching: WorkflowListEntry[] = [];

  for (const ref of refs) {
    let resolved: Awaited<ReturnType<typeof resolveWorkflowReference>>;
    try {
      resolved = await resolveWorkflowReference(ref, resolveOptions);
    } catch (error) {
      if (error instanceof WorkflowResolutionError || error instanceof CliUsageError) {
        continue;
      }
      throw error;
    }
    if (resolved === undefined) {
      continue;
    }
    const entry = buildWorkflowEntry(ref, resolved.workflow, detail);
    if (matchesQuery(entry, queryTokens) && matchesTag(entry, tag)) {
      matching.push(entry);
    }
  }

  for (const entry of await savedFlowCatalogEntries(options.projectRoot, detail)) {
    if (matchesQuery(entry, queryTokens) && matchesTag(entry, tag)) {
      matching.push(entry);
    }
  }
  matching.sort((left, right) => compareRefs(left.ref, right.ref));

  const workflows = matching.slice(offset, offset + limit);
  const nextOffset = offset + workflows.length;
  const nextCursor = nextOffset < matching.length ? encodeCursor(nextOffset) : null;
  return { workflows, nextCursor };
}

/**
 * Describes any CLI-resolvable ref with the same resolver as `run` (registered,
 * package/bundle, or direct file). Unknown refs throw the shared
 * `workflow_not_found` command error with suggestion details.
 */
export async function describeWorkflow(
  options: DescribeWorkflowOptions,
): Promise<WorkflowListEntry> {
  const resolveOptions: ResolveWorkflowReferenceOptions = options;
  let resolved: Awaited<ReturnType<typeof resolveWorkflowReference>>;
  try {
    resolved = await resolveWorkflowReference(options.ref, resolveOptions);
  } catch (error) {
    if (isWorkflowNotFoundError(error)) {
      throw await workflowNotFoundCommandError(options.ref, resolveOptions);
    }
    throw error;
  }
  if (resolved === undefined) {
    throw await workflowNotFoundCommandError(options.ref, resolveOptions);
  }
  const displayName =
    resolved.workflowRef.kind === "saved-flow" ? resolved.workflowRef.name : undefined;
  return buildWorkflowEntry(resolved.id, resolved.workflow, "full", displayName);
}
