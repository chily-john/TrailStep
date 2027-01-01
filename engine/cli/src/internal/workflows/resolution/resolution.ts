import { isAbsolute, resolve } from "node:path";

import { isDirectWorkflowFileReference, lookupRegisteredWorkflowTarget } from "@trailstep/core";
import { CliCommandError, CliUsageError } from "../../command-contract/command-contract.js";
import { packageInstallRootForMetadata } from "../../packages/installer/installer.js";
import { loadTrailStepProjectConfig } from "../../project/config/config.js";
import { parseManifestTarget as parsePackageManifestTarget } from "../../project/package-manifest/package-manifest.js";
import { GLOBAL_REGISTRY_SCOPES, PROJECT_REGISTRY_SCOPES } from "../../project/scope/scope.js";
import type { WorkflowPackageRegistryMetadata } from "../../workflow-vocabulary/workflow-vocabulary.js";
import { discoverWorkflows, resolveInstalledPackageManifest } from "../discovery/discovery.js";
import type { BundleWorkflowReference } from "../reference/reference.js";
import { parseBundleWorkflowId, parseWorkflowId } from "../reference/reference.js";
import {
  findRegisteredWorkflowEntryInScopes,
  listRegisteredWorkflowEntries,
} from "../registry/registry.js";
import {
  hasBundleWorkflowManifest,
  type LoadBundleWorkflowOptions,
  loadBundleWorkflow,
  readBundleWorkflowManifest,
} from "./bundle-resolver.js";
import { loadDirectWorkflowFile } from "./direct-file-resolver.js";
import { WorkflowResolutionError } from "./resolution-error.js";
import type {
  ResolvedWorkflowReference,
  ResolveWorkflowReferenceOptions,
} from "./resolution-types.js";
import {
  isPipeReference,
  isSavedFlowReference,
  resolvePipeReference,
  resolveSavedFlowReference,
} from "./saved-flow-resolver.js";

export type { BundleWorkflowSpecifier } from "./bundle-resolver.js";
export {
  hasBundleWorkflowManifest,
  listBundleWorkflowNames,
  loadBundleWorkflow,
  parseManifestTarget,
  readBundleWorkflowManifest,
} from "./bundle-resolver.js";
export { loadDirectWorkflowExports } from "./direct-file-resolver.js";
export { WorkflowResolutionError } from "./resolution-error.js";
export type {
  ResolvedWorkflow,
  ResolvedWorkflowReference,
  ResolveWorkflowReferenceOptions,
} from "./resolution-types.js";

/**
 * Composes a `package-or-path#exportName` target ref. An existing `#export` on
 * the source is replaced rather than appended, so `add ./flow.mjs#one` cannot
 * produce the duplicated `./flow.mjs#one#one` target (AS7-2).
 */
export function composeWorkflowRef(source: string, exportName: string): string {
  const hashIndex = source.lastIndexOf("#");
  const base = hashIndex > 0 ? source.slice(0, hashIndex) : source;
  return `${base}#${exportName}`;
}

function readExportName(rawRef: string): string | undefined {
  const hashIndex = rawRef.lastIndexOf("#");
  return hashIndex === -1 ? undefined : rawRef.slice(hashIndex + 1);
}

export async function resolveWorkflowReference(
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
): Promise<ResolvedWorkflowReference | undefined> {
  return resolveWorkflowReferenceInternal(rawRef, options, new Set(), []);
}

async function resolveWorkflowReferenceInternal(
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
  resolvingRefs: Set<string>,
  savedFlowStack: readonly string[],
): Promise<ResolvedWorkflowReference | undefined> {
  if (isSavedFlowReference(rawRef) || isPipeReference(rawRef)) {
    const resolveNested = (
      ref: string,
      nestedOptions: ResolveWorkflowReferenceOptions,
      stack: readonly string[],
    ): Promise<ResolvedWorkflowReference | undefined> =>
      resolveWorkflowReferenceInternal(ref, nestedOptions, resolvingRefs, stack);
    if (isPipeReference(rawRef)) {
      return resolvePipeReference(
        rawRef,
        options,
        savedFlowStack,
        resolveNested,
        suggestWorkflowReferences,
      );
    }
    return resolveSavedFlowReference(
      rawRef,
      options,
      savedFlowStack,
      resolveNested,
      suggestWorkflowReferences,
    );
  }

  if (isDirectWorkflowFileReference(rawRef)) {
    const bundleRef = parseDirectLookingBundleWorkflowId(rawRef);
    if (
      bundleRef &&
      (await hasBundleWorkflowManifest(bundleRef.packageName, bundleOptions(options)))
    ) {
      return loadBundleWorkflow(bundleRef, bundleOptions(options));
    }

    const directWorkflow = await loadDirectWorkflowFile(rawRef, options);
    const exportName = readExportName(rawRef);
    return {
      id: exportName === undefined ? directWorkflow.id : `${directWorkflow.id}#${exportName}`,
      workflow: directWorkflow.workflow,
      workflowRef: {
        kind: "direct-file",
        packageName: directWorkflow.id,
        exportName: exportName ?? directWorkflow.workflow.id,
      },
    };
  }

  const bundleRef = parseBundleWorkflowId(rawRef);

  if (bundleRef) {
    return loadBundleWorkflow(bundleRef, bundleOptions(options));
  }

  const registeredWorkflow = await resolveRegisteredWorkflowReference(
    rawRef,
    options,
    resolvingRefs,
    savedFlowStack,
  );
  if (registeredWorkflow) {
    return registeredWorkflow;
  }

  const workflows = await discoverWorkflows({ cwd: options.projectRoot });
  const discoveredWorkflow = workflows.find((workflow) => workflow.id === rawRef);

  if (!discoveredWorkflow) {
    return undefined;
  }

  // Defer legacy ref parsing until a discovered legacy-colon workflow matches,
  // so an unknown bare ref flows through the shared not-found path instead of
  // failing as malformed CLI usage.
  const parsedRef = parseWorkflowId(rawRef);
  return {
    id: discoveredWorkflow.id,
    workflow: discoveredWorkflow.workflow,
    workflowRef: parsedRef,
  };
}

/**
 * Best-effort mapping from a discovered package export name to the workflow
 * key in its `trailstep.workflows` manifest. Packages without a usable
 * manifest fall back to the export name; the resolvable filter later drops
 * candidates that cannot actually load.
 */
async function readManifestWorkflowKeysByExport(
  packageName: string,
  projectRoot: string,
): Promise<ReadonlyMap<string, string>> {
  const keysByExport = new Map<string, string>();

  try {
    const manifest = await resolveInstalledPackageManifest(packageName, projectRoot);
    if (manifest === undefined) {
      return keysByExport;
    }

    const workflows = readBundleWorkflowManifest(manifest.packageJson, packageName);
    const workflowNames = Object.keys(workflows).sort((left, right) => left.localeCompare(right));
    for (const workflowName of workflowNames) {
      const target = workflows[workflowName];
      if (target === undefined) {
        continue;
      }
      try {
        const parsedTarget = parsePackageManifestTarget(target, {
          packageName,
          section: "workflows",
          targetName: workflowName,
          packageDir: manifest.packageDir,
        });
        if (!keysByExport.has(parsedTarget.exportName)) {
          keysByExport.set(parsedTarget.exportName, workflowName);
        }
      } catch {
        // Ignore malformed per-entry targets; resolution rejects unresolved refs.
      }
    }
  } catch {
    // Missing or invalid package metadata falls back to discovered export names.
  }

  return keysByExport;
}

export async function suggestWorkflowReferences(
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
): Promise<readonly string[]> {
  const candidates = new Set<string>();
  const { projectRoot, homeDir } = options;

  try {
    const entries = await listRegisteredWorkflowEntries({ projectRoot, homeDir });
    for (const entry of entries) {
      candidates.add(`${entry.namespace}/${entry.name}`);
    }
  } catch {
    // Catalog lookup for suggestions is best-effort; a config read failure
    // must not mask the primary workflow-not-found error.
  }

  try {
    // Match resolution's project root so suggestions only come from the catalog
    // resolution itself would consult. Suggested package refs use the current
    // hash grammar, mapping discovered exports to their bundle manifest keys.
    const manifestKeysByPackage = new Map<string, ReadonlyMap<string, string>>();
    for (const workflow of await discoverWorkflows({ cwd: projectRoot })) {
      let manifestKeys = manifestKeysByPackage.get(workflow.packageName);
      if (manifestKeys === undefined) {
        manifestKeys = await readManifestWorkflowKeysByExport(workflow.packageName, projectRoot);
        manifestKeysByPackage.set(workflow.packageName, manifestKeys);
      }
      const workflowName = manifestKeys.get(workflow.exportName) ?? workflow.exportName;
      candidates.add(`${workflow.packageName}#${workflowName}`);
    }
  } catch {
    // Package discovery is likewise best-effort for suggestions.
  }

  const resolvable: string[] = [];
  for (const candidate of candidates) {
    try {
      const resolved = await resolveWorkflowReference(candidate, options);
      if (resolved !== undefined) {
        resolvable.push(candidate);
      }
    } catch {
      // Do not suggest a catalog/discovered entry whose target fails resolution.
    }
  }

  return resolvable
    .map((candidate) => ({
      candidate,
      distance: editDistance(rawRef.toLowerCase(), candidate.toLowerCase()),
    }))
    .filter((entry) => {
      const maxLength = Math.max(rawRef.length, entry.candidate.length);
      return entry.distance <= Math.max(2, Math.ceil(maxLength / 3));
    })
    .sort((left, right) =>
      left.distance === right.distance
        ? left.candidate.localeCompare(right.candidate)
        : left.distance - right.distance,
    )
    .slice(0, 5)
    .map((entry) => entry.candidate);
}

const WORKFLOW_NOT_FOUND_HINT = "Run trailstep workflows to see available workflows.";

export interface WorkflowNotFoundRecovery {
  readonly hint: string;
  readonly suggestions: readonly string[];
}

/**
 * One owner for unknown-workflow-ref suggestions and the recovery hint, shared
 * by machine not-found errors and human surfaces such as input-template.
 */
export async function workflowNotFoundRecovery(
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
): Promise<WorkflowNotFoundRecovery> {
  const suggestions = await suggestWorkflowReferences(rawRef, options);
  return { hint: WORKFLOW_NOT_FOUND_HINT, suggestions };
}

/**
 * One owner for the CLI's unknown-workflow-ref machine error: stable code,
 * actionable message, and suggestion details used by run and describe.
 */
export async function workflowNotFoundCommandError(
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
): Promise<CliCommandError> {
  const { suggestions, hint } = await workflowNotFoundRecovery(rawRef, options);
  return new CliCommandError("workflow_not_found", `Workflow not found: ${rawRef}. ${hint}`, {
    details: { suggestions: [...suggestions, hint] },
  });
}

/** Whether a resolver failure means the requested workflow ref was not found. */
export function isWorkflowNotFoundError(error: unknown): boolean {
  if (error instanceof WorkflowResolutionError) {
    return /not found|Missing workflow export/iu.test(error.message);
  }
  if (error instanceof CliUsageError) {
    return /^Direct workflow (?:file|source) not found:/u.test(error.reason);
  }
  return false;
}

function editDistance(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    let diagonal = previous[0] ?? 0;
    previous[0] = leftIndex;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const above = previous[rightIndex] ?? 0;
      const cost = left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1;
      previous[rightIndex] = Math.min(
        (previous[rightIndex] ?? 0) + 1,
        (previous[rightIndex - 1] ?? 0) + 1,
        diagonal + cost,
      );
      diagonal = above;
    }
  }
  return previous[right.length] ?? 0;
}

function parseDirectLookingBundleWorkflowId(rawRef: string): BundleWorkflowReference | undefined {
  try {
    return parseBundleWorkflowId(rawRef);
  } catch {
    return undefined;
  }
}

async function resolveRegisteredWorkflowReference(
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
  resolvingRefs: Set<string>,
  savedFlowStack: readonly string[],
): Promise<ResolvedWorkflowReference | undefined> {
  if (rawRef.includes(":") || rawRef.includes("#")) {
    return undefined;
  }

  const { homeDir, projectRoot } = options;
  // One loader, one merge: project scope resolves local > project, and the user registry is
  // global. Two separate loaders previously meant two different notions of "the registry".
  const { workflowRegistry: projectRegistry, globalWorkflowRegistry: userRegistry } =
    await loadTrailStepProjectConfig(projectRoot, { homeDir });
  const lookup = lookupRegisteredWorkflowTarget(rawRef, {
    projectRegistry,
    globalRegistry: userRegistry,
  });

  if (lookup === undefined) {
    return undefined;
  }

  if (lookup.status === "namespace-missing") {
    throw new WorkflowResolutionError(`Registered workflow namespace not found for ref: ${rawRef}`);
  }

  if (lookup.status === "name-missing") {
    throw new WorkflowResolutionError(`Registered workflow not found for ref: ${rawRef}`);
  }

  const entry = await findRegisteredWorkflowEntryInScopes(
    lookup.namespace,
    lookup.name,
    lookup.registryScope === "project" ? PROJECT_REGISTRY_SCOPES : GLOBAL_REGISTRY_SCOPES,
    { projectRoot, homeDir },
  );
  const packageMetadata = entry?.packageMetadata;
  const match: RegistryTargetMatch = {
    canonicalRef: lookup.canonicalRef,
    targetRef: normalizeRegistryTargetRef(
      entry?.targetRef ?? lookup.targetRef,
      lookup.registryScope === "project" ? projectRoot : homeDir,
    ),
    ...(packageMetadata === undefined ? {} : { packageMetadata }),
  };

  return resolveRegistryTarget(lookup.canonicalRef, match, options, resolvingRefs, savedFlowStack);
}

interface RegistryTargetMatch {
  readonly canonicalRef: string;
  readonly targetRef: string;
  readonly packageMetadata?: WorkflowPackageRegistryMetadata;
}

function normalizeRegistryTargetRef(targetRef: string, baseDir: string): string {
  if (targetRef === "~") {
    return baseDir;
  }

  if (targetRef.startsWith("~/") || targetRef.startsWith("~\\")) {
    return resolve(baseDir, targetRef.slice(2));
  }

  if (isDirectWorkflowFileReference(targetRef) && !isAbsolute(targetRef)) {
    return resolve(baseDir, targetRef);
  }

  return targetRef;
}

async function resolveRegistryTarget(
  requestedRef: string,
  match: RegistryTargetMatch,
  options: ResolveWorkflowReferenceOptions,
  resolvingRefs: Set<string>,
  savedFlowStack: readonly string[],
): Promise<ResolvedWorkflowReference> {
  if (resolvingRefs.has(requestedRef)) {
    throw new WorkflowResolutionError(
      `Registered workflow cycle detected for ref: ${requestedRef}`,
    );
  }

  resolvingRefs.add(requestedRef);
  const targetOptions = resolveOptionsForRegistryTarget(match, options);
  const resolvedTarget = await resolveWorkflowReferenceInternal(
    match.targetRef,
    targetOptions,
    resolvingRefs,
    savedFlowStack,
  );
  resolvingRefs.delete(requestedRef);

  if (!resolvedTarget) {
    throw new WorkflowResolutionError(
      `Registered workflow target not found for ref: ${requestedRef} -> ${match.targetRef}`,
    );
  }

  return { ...resolvedTarget, id: requestedRef };
}

function bundleOptions(options: ResolveWorkflowReferenceOptions): LoadBundleWorkflowOptions {
  return { cwd: options.cwd, packageRoot: options.packageRoot ?? options.projectRoot };
}

function resolveOptionsForRegistryTarget(
  match: RegistryTargetMatch,
  options: ResolveWorkflowReferenceOptions,
): ResolveWorkflowReferenceOptions {
  if (match.packageMetadata === undefined) {
    return options;
  }

  const installRoot = packageInstallRootForMetadata(match.packageMetadata, {
    projectRoot: options.projectRoot,
    homeDir: options.homeDir,
  });
  return {
    ...options,
    cwd: installRoot,
    packageRoot: installRoot,
  };
}
