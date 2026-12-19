import { statSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";

import { isRecord } from "../../../json/json.js";

/** Workflow registry map: namespace -> registration name -> target ref. */
export type WorkflowRegistry = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface RegisteredWorkflowLookupLayers {
  /** Project-scope merged registry (local over project). */
  readonly projectRegistry: WorkflowRegistry;
  /** User-level registry from the global config layer only. */
  readonly globalRegistry: WorkflowRegistry;
}

export type RegisteredWorkflowLookup =
  | { readonly status: "namespace-missing"; readonly namespace: string; readonly name: string }
  | { readonly status: "name-missing"; readonly namespace: string; readonly name: string }
  | {
      readonly status: "matched";
      readonly canonicalRef: string;
      readonly namespace: string;
      readonly name: string;
      readonly targetRef: string;
      readonly registryScope: "project" | "global";
    };

const extensionlessSourceCandidates = [".ts", ".mts", ".js", ".mjs"] as const;
const directoryIndexCandidates = ["index.ts", "index.mts", "index.js", "index.mjs"] as const;

export type DirectWorkflowSourceResolution =
  | { readonly status: "found"; readonly path: string }
  | { readonly status: "tsx-unsupported"; readonly path: string }
  | { readonly status: "file-not-found"; readonly path: string }
  | { readonly status: "source-not-found"; readonly path: string };

/**
 * Path-shaped workflow reference detection. A direct ref is resolved against
 * the invocation cwd and may carry a `#exportName` suffix.
 */
export function isDirectWorkflowFileReference(rawRef: string): boolean {
  return isDirectWorkflowFileReferencePrefix(stripExportName(rawRef));
}

function isDirectWorkflowFileReferencePrefix(pathRef: string): boolean {
  return (
    pathRef.startsWith("./") ||
    pathRef.startsWith("../") ||
    pathRef.startsWith(".\\") ||
    pathRef.startsWith("..\\") ||
    isAbsolute(pathRef) ||
    /^[A-Za-z]:[\\/]/u.test(pathRef) ||
    pathRef.startsWith("\\\\")
  );
}

function stripExportName(rawRef: string): string {
  const hashIndex = rawRef.lastIndexOf("#");
  return hashIndex === -1 ? rawRef : rawRef.slice(0, hashIndex);
}

/**
 * Resolves a direct workflow source path with the CLI's candidate order:
 * exact file, directory index, extensionless `.ts/.mts/.js/.mjs`, then a
 * trailing `.tsx` probe (reported as unsupported instead of imported).
 */
export function resolveDirectWorkflowSourcePath(basePath: string): DirectWorkflowSourceResolution {
  const extension = extname(basePath).toLowerCase();

  if (extension === ".tsx") {
    return { status: "tsx-unsupported", path: basePath };
  }

  if (extension !== "") {
    if (fileExists(basePath)) {
      return { status: "found", path: basePath };
    }
    return isJavaScriptExtension(extension)
      ? { status: "file-not-found", path: basePath }
      : { status: "source-not-found", path: basePath };
  }

  if (fileExists(basePath)) {
    return { status: "found", path: basePath };
  }

  if (directoryExists(basePath)) {
    for (const indexFile of directoryIndexCandidates) {
      const candidate = join(basePath, indexFile);
      if (fileExists(candidate)) {
        return { status: "found", path: candidate };
      }
    }
    const tsxIndexPath = join(basePath, "index.tsx");
    if (fileExists(tsxIndexPath)) {
      return { status: "tsx-unsupported", path: tsxIndexPath };
    }
    return { status: "source-not-found", path: basePath };
  }

  for (const candidateExtension of extensionlessSourceCandidates) {
    const candidate = `${basePath}${candidateExtension}`;
    if (fileExists(candidate)) {
      return { status: "found", path: candidate };
    }
  }

  if (fileExists(`${basePath}.tsx`)) {
    return { status: "tsx-unsupported", path: `${basePath}.tsx` };
  }
  return { status: "source-not-found", path: basePath };
}

function isJavaScriptExtension(extension: string): boolean {
  return /\.[cm]?js$/iu.test(extension);
}

function fileExists(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function directoryExists(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Parses one or more raw config objects into the effective workflow registry.
 * Lower-precedence entries come first; `workflows` objects merge recursively
 * (matching the CLI's scope merge) and only string-valued leaves survive.
 */
export function parseWorkflowRegistryConfig(configs: readonly unknown[]): WorkflowRegistry {
  let mergedWorkflows: unknown;
  for (const config of configs) {
    if (!isRecord(config)) {
      continue;
    }
    const value = config.workflows;
    if (value === undefined) {
      continue;
    }
    mergedWorkflows = mergeWorkflowValues(mergedWorkflows, value);
  }

  if (!isRecord(mergedWorkflows)) {
    return {};
  }
  return parseRegistryBuckets(mergedWorkflows);
}

function mergeWorkflowValues(base: unknown, override: unknown): unknown {
  if (override === undefined) {
    return base;
  }
  if (isRecord(base) && isRecord(override)) {
    const merged: Record<string, unknown> = { ...base };
    for (const [key, overrideValue] of Object.entries(override)) {
      if (overrideValue === undefined) {
        continue;
      }
      merged[key] = mergeWorkflowValues(merged[key], overrideValue);
    }
    return merged;
  }
  return override;
}

function parseRegistryBuckets(value: Readonly<Record<string, unknown>>): WorkflowRegistry {
  const registry: Record<string, Record<string, string>> = {};

  for (const [namespace, entries] of Object.entries(value)) {
    if (!isRecord(entries)) {
      continue;
    }

    const registeredWorkflows = Object.fromEntries(
      Object.entries(entries).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );

    if (Object.keys(registeredWorkflows).length > 0) {
      registry[namespace] = registeredWorkflows;
    }
  }

  return registry;
}

/**
 * Looks up a workflow reference in the layered registries using the CLI's
 * resolution precedence: explicit `project`/`global` namespaces stay in their
 * own layer; any other namespace resolves project-first and is shadowed as a
 * whole by the project layer, including a missing name; unqualified names try
 * `project` then `global`. Returns `undefined` when the ref is not a registry
 * lookup at all (package/bundle refs, or an unregistered unqualified name that
 * may still resolve by discovery).
 */
export function lookupRegisteredWorkflowTarget(
  rawRef: string,
  layers: RegisteredWorkflowLookupLayers,
): RegisteredWorkflowLookup | undefined {
  if (rawRef.includes(":") || rawRef.includes("#")) {
    return undefined;
  }

  const registeredRef = parseRegisteredWorkflowRef(rawRef);
  if (registeredRef !== undefined) {
    const source = registrySourceForNamespace(registeredRef.namespace, layers);
    if (source === undefined) {
      return {
        status: "namespace-missing",
        namespace: registeredRef.namespace,
        name: registeredRef.name,
      };
    }
    const targetRef = source.registry[registeredRef.namespace]?.[registeredRef.name];
    if (targetRef === undefined) {
      return {
        status: "name-missing",
        namespace: registeredRef.namespace,
        name: registeredRef.name,
      };
    }
    return {
      status: "matched",
      canonicalRef: `${registeredRef.namespace}/${registeredRef.name}`,
      namespace: registeredRef.namespace,
      name: registeredRef.name,
      targetRef,
      registryScope: source.registryScope,
    };
  }

  const projectTargetRef = layers.projectRegistry.project?.[rawRef];
  if (projectTargetRef !== undefined) {
    return {
      status: "matched",
      canonicalRef: `project/${rawRef}`,
      namespace: "project",
      name: rawRef,
      targetRef: projectTargetRef,
      registryScope: "project",
    };
  }

  const globalTargetRef = layers.globalRegistry.global?.[rawRef];
  if (globalTargetRef !== undefined) {
    return {
      status: "matched",
      canonicalRef: `global/${rawRef}`,
      namespace: "global",
      name: rawRef,
      targetRef: globalTargetRef,
      registryScope: "global",
    };
  }

  return undefined;
}

function parseRegisteredWorkflowRef(
  rawRef: string,
): { readonly namespace: string; readonly name: string } | undefined {
  const separatorIndex = rawRef.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex === rawRef.length - 1) {
    return undefined;
  }

  return {
    namespace: rawRef.slice(0, separatorIndex),
    name: rawRef.slice(separatorIndex + 1),
  };
}

function registrySourceForNamespace(
  namespace: string,
  layers: RegisteredWorkflowLookupLayers,
):
  | { readonly registry: WorkflowRegistry; readonly registryScope: "project" | "global" }
  | undefined {
  if (namespace === "project") {
    return layers.projectRegistry.project === undefined
      ? undefined
      : { registry: layers.projectRegistry, registryScope: "project" };
  }

  if (namespace === "global") {
    return layers.globalRegistry.global === undefined
      ? undefined
      : { registry: layers.globalRegistry, registryScope: "global" };
  }

  if (layers.projectRegistry[namespace] !== undefined) {
    return { registry: layers.projectRegistry, registryScope: "project" };
  }

  if (layers.globalRegistry[namespace] !== undefined) {
    return { registry: layers.globalRegistry, registryScope: "global" };
  }

  return undefined;
}
