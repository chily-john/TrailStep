import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { type authoring, isPlainObject, resolveDirectWorkflowSourcePath } from "@trailstep/core";
import { tsImport } from "tsx/esm/api";

import { CliUsageError } from "../../command-contract/command-contract.js";
import {
  PackageManifestError,
  parseDirectModuleRef,
} from "../../project/package-manifest/package-manifest.js";
import { isWorkflow } from "../discovery/discovery.js";
import { WorkflowResolutionError } from "./resolution-error.js";

type Workflow<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
> = authoring.Workflow<TInput, TOutput>;

export interface LoadDirectWorkflowFileOptions {
  readonly cwd: string;
}

export interface ResolvedDirectWorkflowFile {
  readonly id: string;
  readonly workflow: Workflow;
}

export interface ResolvedDirectWorkflowExports {
  readonly id: string;
  readonly modulePath: string;
  readonly exportName?: string;
  readonly workflows: readonly DirectWorkflowExportDescriptor[];
}

export interface DirectWorkflowExportDescriptor {
  readonly name: string;
  readonly workflow: Workflow;
}

interface DirectWorkflowSourceRef {
  readonly modulePath: string;
  readonly canonicalSourceRef: string;
  readonly exportName?: string;
}

export async function loadDirectWorkflowFile(
  rawPath: string,
  options: LoadDirectWorkflowFileOptions,
): Promise<ResolvedDirectWorkflowFile> {
  const resolvedRef = await resolveDirectWorkflowSourceRef(rawPath, options);
  const workflowModule = await importDirectWorkflowModule(resolvedRef.modulePath);
  const workflow = selectWorkflowExport(
    workflowModule,
    resolvedRef.modulePath,
    resolvedRef.exportName,
  );

  return { id: resolvedRef.canonicalSourceRef, workflow };
}

export async function loadDirectWorkflowExports(
  rawPath: string,
  options: LoadDirectWorkflowFileOptions,
): Promise<ResolvedDirectWorkflowExports> {
  const resolvedRef = await resolveDirectWorkflowSourceRef(rawPath, options);
  const workflowModule = await importDirectWorkflowModule(resolvedRef.modulePath);
  const workflowExports = listDirectWorkflowExports(normalizeWorkflowModule(workflowModule));

  if (resolvedRef.exportName === undefined) {
    return {
      id: resolvedRef.canonicalSourceRef,
      modulePath: resolvedRef.modulePath,
      workflows: workflowExports,
    };
  }

  const workflow = workflowExports.find((entry) => entry.name === resolvedRef.exportName);
  return {
    id: resolvedRef.canonicalSourceRef,
    modulePath: resolvedRef.modulePath,
    exportName: resolvedRef.exportName,
    workflows: workflow === undefined ? [] : [workflow],
  };
}

async function resolveDirectWorkflowSourceRef(
  rawRef: string,
  options: LoadDirectWorkflowFileOptions,
): Promise<DirectWorkflowSourceRef> {
  let parsedRef: ReturnType<typeof parseDirectModuleRef>;
  try {
    parsedRef = parseDirectModuleRef(rawRef);
  } catch (error) {
    if (error instanceof PackageManifestError) {
      throw new CliUsageError(error.message);
    }
    throw error;
  }
  const { moduleRef: pathRef, exportName } = parsedRef;
  const basePath = isAbsolute(pathRef) ? resolve(pathRef) : resolve(options.cwd, pathRef);
  const resolvedSource = resolveDirectWorkflowSourcePath(basePath);

  switch (resolvedSource.status) {
    case "found":
      return {
        modulePath: resolvedSource.path,
        canonicalSourceRef: resolvedSource.path,
        exportName,
      };
    case "tsx-unsupported":
      return throwUnsupportedTsx(resolvedSource.path);
    case "file-not-found":
      throw new CliUsageError(`Direct workflow file not found: ${resolvedSource.path}`);
    case "source-not-found":
      throw new CliUsageError(`Direct workflow source not found: ${resolvedSource.path}`);
  }
}

async function importDirectWorkflowModule(path: string): Promise<Record<string, unknown>> {
  try {
    if (isTypeScriptSourcePath(path)) {
      return (await tsImport(pathToFileURL(path).href, {
        parentURL: pathToFileURL(path).href,
      })) as Record<string, unknown>;
    }

    return (await import(pathToFileURL(path).href)) as Record<string, unknown>;
  } catch (error) {
    throw new WorkflowResolutionError(`Unable to import direct workflow source: ${path}`, {
      cause: error,
    });
  }
}

function isTypeScriptSourcePath(path: string): boolean {
  return /\.(?:ts|mts)$/iu.test(path);
}

function throwUnsupportedTsx(path: string): never {
  throw new CliUsageError(
    `Unsupported direct workflow source extension .tsx for ${path}. JSX workflow source files are not supported by trailstep add/run yet; use .ts, .mts, .js, or .mjs.`,
  );
}

function selectWorkflowExport(
  workflowModule: Record<string, unknown>,
  path: string,
  exportName?: string,
): Workflow {
  const normalizedModule = normalizeWorkflowModule(workflowModule);
  const workflowExports = listDirectWorkflowExports(normalizedModule);
  const availableWorkflowExports = formatAvailableWorkflowExports(workflowExports);

  if (exportName !== undefined) {
    if (exportName.length === 0) {
      throw new WorkflowResolutionError(
        `Invalid workflow export name in direct workflow source: ${path}. Use path#exportName to select a workflow export. ${availableWorkflowExports}`,
      );
    }

    const exportedValue = normalizedModule[exportName];
    if (isWorkflow(exportedValue)) {
      return exportedValue;
    }

    if (!Object.hasOwn(normalizedModule, exportName)) {
      throw new WorkflowResolutionError(
        `Missing workflow export ${exportName} in direct workflow source: ${path}. ${availableWorkflowExports}`,
      );
    }

    throw new WorkflowResolutionError(
      `Invalid workflow export ${exportName} in direct workflow source: ${path}. ${availableWorkflowExports}`,
    );
  }

  if (workflowExports.length === 0) {
    throw new WorkflowResolutionError(`No workflows found in direct workflow file: ${path}`);
  }

  if (workflowExports.length > 1) {
    throw new WorkflowResolutionError(
      `Direct workflow file has multiple workflow exports: ${path}. Use path#exportName to select one workflow export, or use bulk add to register all workflows. ${availableWorkflowExports}`,
    );
  }

  // Direct local files intentionally select by count, not by export name: a default export
  // is accepted only when it is the sole valid workflow export, so default + named workflows
  // remains ambiguous instead of silently choosing one workflow.
  return workflowExports[0]?.workflow as Workflow;
}

export function listDirectWorkflowExports(
  workflowModule: Record<string, unknown>,
): readonly DirectWorkflowExportDescriptor[] {
  return Object.entries(workflowModule)
    .sort(([leftName], [rightName]) => leftName.localeCompare(rightName))
    .filter((entry): entry is [string, Workflow] => isWorkflow(entry[1]))
    .map(([name, workflow]) => ({ name, workflow }));
}

function formatAvailableWorkflowExports(
  workflowExports: readonly DirectWorkflowExportDescriptor[],
): string {
  if (workflowExports.length === 0) {
    return "Available workflow exports: none.";
  }

  return `Available workflow exports: ${workflowExports.map((entry) => entry.name).join(", ")}.`;
}

function normalizeWorkflowModule(workflowModule: Record<string, unknown>): Record<string, unknown> {
  const defaultExport = workflowModule.default;
  if (isPlainObject(defaultExport) && !isWorkflow(defaultExport) && "default" in defaultExport) {
    return { ...workflowModule, default: defaultExport.default };
  }

  return workflowModule;
}
