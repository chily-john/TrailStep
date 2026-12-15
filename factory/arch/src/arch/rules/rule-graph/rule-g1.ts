import path from "node:path";
import type { ArchGraph, GraphEdge } from "../../engine/engine.js";
import type { ArchManifest } from "../../manifest.js";
import {
  componentMembership,
  createDiagnostic,
  type Diagnostic,
  stronglyConnectedComponents,
} from "../kernel/kernel.js";

/**
 * The two SCC views the scorecard reports for each graph: value-only and all
 * edges (G-2a). The owner view is the same shape keyed by owner folder.
 */
export interface SccResult {
  readonly value: string[][];
  readonly all: string[][];
}

/** Historical name kept for the group SCC view. */
export type GroupSccResult = SccResult;

/** One cycle G1 accepted because a declared dispatcher provably mediates it. */
export interface DispatcherCycles {
  readonly dispatcher: string;
  /** How many folders the accepted cycle spans; 0 means the declaration is stale. */
  readonly spokes: number;
}

type CycleView = "value" | "all";

/** Production edges for one view: tests excluded, type-only optional. */
function productionCycleEdges(
  graph: ArchGraph,
  manifest: ArchManifest,
  view: CycleView,
): readonly GraphEdge[] {
  const testSuffix = manifest.conventions.testSuffix;
  return graph.edges.filter((edge) => {
    if (edge.from.endsWith(testSuffix) || edge.to.endsWith(testSuffix)) {
      return false;
    }
    return view === "all" || edge.kind === "value";
  });
}

function groupEdges(
  graph: ArchGraph,
  manifest: ArchManifest,
  view: CycleView,
): readonly (readonly [string, string])[] {
  return productionCycleEdges(graph, manifest, view)
    .filter((edge) => edge.fromGroup !== null && edge.toGroup !== null)
    .map((edge) => [edge.fromGroup ?? "", edge.toGroup ?? ""] as const);
}

/**
 * G1 (amended G-2a): folder-level cycles over the manifest's top-level groups,
 * counting value and type-only edges. The value-only view is kept for the
 * scorecard's diagnosis split; the all-edge view is the violation list. Test
 * files are excluded, exactly like the measured parent graph.
 */
export function computeGroupSccs(graph: ArchGraph, manifest: ArchManifest): GroupSccResult {
  const nodes = graph.groups.map((group) => group.name);
  return {
    value: stronglyConnectedComponents(nodes, groupEdges(graph, manifest, "value")),
    all: stronglyConnectedComponents(nodes, groupEdges(graph, manifest, "all")),
  };
}

/** Membership totals for the scorecard (7 value / 9 all on the measured tree). */
export function groupSccMetric(result: GroupSccResult): {
  readonly value: { readonly count: number; readonly groups: number };
  readonly all: { readonly count: number; readonly groups: number };
} {
  return {
    value: { count: result.value.length, groups: componentMembership(result.value) },
    all: { count: result.all.length, groups: componentMembership(result.all) },
  };
}

/** One group's owner-folder SCC view; group roots are disjoint by construction. */
interface OwnerSccBreakdown {
  readonly group: string;
  readonly root: string;
  readonly value: string[][];
  readonly all: string[][];
}

function isInside(folder: string, value: string): boolean {
  return value.startsWith(`${folder}/`);
}

function componentsByFirstMember(components: readonly (readonly string[])[]): string[][] {
  return components
    .map((component) => [...component])
    .sort((left, right) => (left[0] ?? "").localeCompare(right[0] ?? ""));
}

/**
 * G1's owner-view dispatcher allowance: given a cyclic component and the owner
 * edges among its members, remove every edge incident to a declared dispatcher
 * and report the components that still cycle. Empty means the cycle was
 * dispatcher-mediated.
 */
function residualCycles(
  members: readonly string[],
  edges: readonly (readonly [string, string])[],
  dispatchers: ReadonlySet<string>,
): string[][] {
  const memberSet = new Set(members);
  const filtered = edges.filter(
    ([from, to]) =>
      memberSet.has(from) && memberSet.has(to) && !dispatchers.has(from) && !dispatchers.has(to),
  );
  return componentsByFirstMember(
    stronglyConnectedComponents(members, filtered).filter((component) => component.length > 1),
  );
}

/** True when `owner` is the declared dispatcher folder itself or nested under it. */
function isDispatcherOwner(dispatcher: string, owner: string): boolean {
  return owner === dispatcher || isInside(dispatcher, owner);
}

/** Whether a production file edge has an endpoint inside a dispatcher folder. */
function edgeTouchesDispatcher(edge: GraphEdge, dispatchers: readonly string[]): boolean {
  if (dispatchers.length === 0) {
    return false;
  }
  const fromOwner = path.posix.dirname(edge.from);
  const toOwner = path.posix.dirname(edge.to);
  return dispatchers.some(
    (dispatcher) =>
      isDispatcherOwner(dispatcher, fromOwner) || isDispatcherOwner(dispatcher, toOwner),
  );
}

/**
 * The group view's dispatcher allowance: remove only the group edges whose
 * production file edges are incident to an applicable dispatcher folder, not
 * every edge of the group that contains a dispatcher. A group pair keeps an
 * edge whenever at least one underlying file edge bypasses the dispatcher, so
 * a declaration in one owner folder cannot silence an unrelated cross-group
 * cycle.
 */
function residualGroupCycles(
  members: readonly string[],
  graph: ArchGraph,
  manifest: ArchManifest,
  dispatchers: readonly string[],
): string[][] {
  const memberSet = new Set(members);
  const filtered = productionCycleEdges(graph, manifest, "all").filter(
    (edge) =>
      edge.fromGroup !== null &&
      edge.toGroup !== null &&
      memberSet.has(edge.fromGroup) &&
      memberSet.has(edge.toGroup) &&
      !edgeTouchesDispatcher(edge, dispatchers),
  );
  return componentsByFirstMember(
    stronglyConnectedComponents(
      members,
      filtered.map((edge) => [edge.fromGroup ?? "", edge.toGroup ?? ""] as const),
    ).filter((component) => component.length > 1),
  );
}

/** Every owner folder: the immediate dirname of a production source file. */
function ownerNodes(graph: ArchGraph, manifest: ArchManifest): string[] {
  const testSuffix = manifest.conventions.testSuffix;
  return [
    ...new Set(
      graph.files
        .filter((file) => !file.path.endsWith(testSuffix))
        .map((file) => path.posix.dirname(file.path)),
    ),
  ].sort();
}

/**
 * Owner-folder edges: a production file edge A→B becomes an owner edge when the
 * two files live in different folders. Edges inside one owner folder never make
 * an owner-folder cycle.
 */
function ownerEdges(
  graph: ArchGraph,
  manifest: ArchManifest,
  view: CycleView,
): readonly (readonly [string, string])[] {
  const edges: (readonly [string, string])[] = [];
  for (const edge of productionCycleEdges(graph, manifest, view)) {
    const fromOwner = path.posix.dirname(edge.from);
    const toOwner = path.posix.dirname(edge.to);
    if (fromOwner !== toOwner) {
      edges.push([fromOwner, toOwner]);
    }
  }
  return edges;
}

/**
 * G-2a's owner-folder view, computed independently inside each top-level
 * group. A cycle between folders nested in one group (for example
 * `contracts/agents ↮ contracts/run-context`) is invisible to the group graph,
 * so it gets its own SCC computation. A cycle that spans two top-level groups
 * is the group SCC's job: restricting each computation to one group's root
 * means that cross-group cycle is never duplicated as an owner diagnostic.
 * Value and type-only edges both count; tests are excluded consistently.
 */
function computeOwnerSccsByGroup(graph: ArchGraph, manifest: ArchManifest): OwnerSccBreakdown[] {
  const nodes = ownerNodes(graph, manifest);
  const valueEdges = ownerEdges(graph, manifest, "value");
  const allEdges = ownerEdges(graph, manifest, "all");

  return [...graph.groups]
    .sort((left, right) => left.root.localeCompare(right.root))
    .map((group) => {
      const groupNodes = nodes.filter((node) => node === group.root || isInside(group.root, node));
      const nodeSet = new Set(groupNodes);
      const edgesInGroup = (
        edges: readonly (readonly [string, string])[],
      ): readonly (readonly [string, string])[] =>
        edges.filter(([from, to]) => nodeSet.has(from) && nodeSet.has(to));
      return {
        group: group.name,
        root: group.root,
        value: stronglyConnectedComponents(groupNodes, edgesInGroup(valueEdges)),
        all: stronglyConnectedComponents(groupNodes, edgesInGroup(allEdges)),
      };
    });
}

/** The per-group owner components, flattened into the scorecard's two views. */
export function computeOwnerSccs(graph: ArchGraph, manifest: ArchManifest): SccResult {
  const perGroup = computeOwnerSccsByGroup(graph, manifest);
  return {
    value: componentsByFirstMember(perGroup.flatMap((entry) => entry.value)),
    all: componentsByFirstMember(perGroup.flatMap((entry) => entry.all)),
  };
}

/** Owner SCC telemetry, reported alongside (never instead of) group counts. */
export function ownerSccMetric(result: SccResult): {
  readonly value: { readonly count: number; readonly folders: number };
  readonly all: { readonly count: number; readonly folders: number };
} {
  return {
    value: { count: result.value.length, folders: componentMembership(result.value) },
    all: { count: result.all.length, folders: componentMembership(result.all) },
  };
}

/** One G1 view's verdict plus the dispatchers its cyclic components involved. */
interface G1ViewEvaluation {
  readonly diagnostics: Diagnostic[];
  readonly accepted: DispatcherCycles[];
  readonly involved: readonly string[];
}

function groupCycleDiagnostic(
  manifest: ArchManifest,
  rootByGroup: ReadonlyMap<string, string>,
  members: readonly string[],
): Diagnostic {
  return createDiagnostic(manifest, "G1", {
    file: rootByGroup.get(members[0] ?? "") ?? members[0] ?? "",
    target: members.join(", "),
    targetKind: "group",
    message: `folder cycle across ${members.length} groups: ${members.join(", ")}.`,
  });
}

/**
 * The group view's two-pass verdict. A declared dispatcher belongs to the
 * group whose root contains it, and the allowance removes only the group edges
 * backed by file edges incident to that dispatcher folder. A group edge backed
 * by any non-dispatcher file edge survives, so a dispatcher declaration cannot
 * exempt unrelated cross-group cycles. With no applicable dispatcher this is
 * exactly the old one-diagnostic-per-SCC behaviour.
 */
function evaluateGroupCycles(graph: ArchGraph, manifest: ArchManifest): G1ViewEvaluation {
  const rootByGroup = new Map(graph.groups.map((group) => [group.name, group.root]));
  const dispatchers = manifest.dispatchers;
  const diagnostics: Diagnostic[] = [];
  const accepted: DispatcherCycles[] = [];
  const involved: string[] = [];

  for (const members of computeGroupSccs(graph, manifest).all) {
    const applicable = dispatchers.filter((dispatcher) =>
      members.some((name) => {
        const root = rootByGroup.get(name);
        return root !== undefined && (dispatcher === root || isInside(root, dispatcher));
      }),
    );
    if (applicable.length === 0) {
      diagnostics.push(groupCycleDiagnostic(manifest, rootByGroup, members));
      continue;
    }
    involved.push(...applicable);

    const residual = residualGroupCycles(members, graph, manifest, applicable);
    if (residual.length === 0) {
      for (const dispatcher of applicable) {
        accepted.push({ dispatcher, spokes: members.length });
      }
      continue;
    }
    for (const component of residual) {
      diagnostics.push(groupCycleDiagnostic(manifest, rootByGroup, component));
    }
  }

  return { diagnostics, accepted, involved };
}

/** One diagnostic per surviving group SCC, naming its complete membership. */
function g1GroupCycles(graph: ArchGraph, manifest: ArchManifest): Diagnostic[] {
  return evaluateGroupCycles(graph, manifest).diagnostics;
}

function ownerCycleDiagnostic(
  manifest: ArchManifest,
  group: string,
  members: readonly string[],
): Diagnostic {
  return createDiagnostic(manifest, "G1", {
    file: members[0] ?? "",
    target: members.join(", "),
    targetKind: "owner",
    message: `owner-folder cycle in group ${group} across ${members.length} owner folders: ${members.join(", ")}.`,
  });
}

/**
 * The owner view's two-pass verdict. A declared dispatcher applies when it is
 * one of the component's members or an ancestor of one; the allowance removes
 * the incident edges of every member the dispatcher covers. With no applicable
 * dispatcher this emits the same diagnostics as before.
 */
function evaluateOwnerCycles(graph: ArchGraph, manifest: ArchManifest): G1ViewEvaluation {
  const edges = ownerEdges(graph, manifest, "all");
  const dispatchers = manifest.dispatchers;
  const diagnostics: Diagnostic[] = [];
  const accepted: DispatcherCycles[] = [];
  const involved: string[] = [];

  for (const entry of computeOwnerSccsByGroup(graph, manifest)) {
    for (const members of entry.all) {
      const applicable = dispatchers.filter((dispatcher) =>
        members.some((member) => member === dispatcher || isInside(dispatcher, member)),
      );
      if (applicable.length === 0) {
        diagnostics.push(ownerCycleDiagnostic(manifest, entry.group, members));
        continue;
      }
      involved.push(...applicable);

      const mediatedMembers = new Set(
        members.filter((member) =>
          applicable.some((dispatcher) => member === dispatcher || isInside(dispatcher, member)),
        ),
      );
      const residual = residualCycles(members, edges, mediatedMembers);
      if (residual.length === 0) {
        for (const dispatcher of applicable) {
          accepted.push({ dispatcher, spokes: members.length });
        }
        continue;
      }
      for (const component of residual) {
        diagnostics.push(ownerCycleDiagnostic(manifest, entry.group, component));
      }
    }
  }

  return { diagnostics, accepted, involved };
}

/**
 * One diagnostic per surviving owner-folder SCC in each group's owner graph.
 * The group name is part of the message so a same-named owner in another group
 * can never be confused with this component.
 */
function g1OwnerCycles(graph: ArchGraph, manifest: ArchManifest): Diagnostic[] {
  return evaluateOwnerCycles(graph, manifest).diagnostics;
}

/**
 * Every construct a declared dispatcher accepted. The scorecard carries this
 * beside the raw SCC counts (`computeGroupSccs`/`computeOwnerSccs` stay the
 * measurement); a declaration that sat in no cycle stays visible with
 * `spokes: 0` rather than disappearing.
 */
export function computeDispatcherCycles(
  graph: ArchGraph,
  manifest: ArchManifest,
): DispatcherCycles[] {
  const evaluations = [evaluateGroupCycles(graph, manifest), evaluateOwnerCycles(graph, manifest)];
  const accepted = evaluations.flatMap((evaluation) => evaluation.accepted);
  const involved = new Set(evaluations.flatMap((evaluation) => evaluation.involved));
  for (const dispatcher of manifest.dispatchers) {
    if (!involved.has(dispatcher)) {
      accepted.push({ dispatcher, spokes: 0 });
    }
  }
  return accepted.sort(
    (left, right) => left.dispatcher.localeCompare(right.dispatcher) || left.spokes - right.spokes,
  );
}

/**
 * G1's full violation list: one deterministic diagnostic per group SCC and one
 * per owner-folder SCC inside each group's owner graph. They are deliberately
 * separate rows — the group view is the historical telemetry, the owner view is
 * the nested-cycle gate.
 */
export function g1Cycles(graph: ArchGraph, manifest: ArchManifest): Diagnostic[] {
  return [...g1GroupCycles(graph, manifest), ...g1OwnerCycles(graph, manifest)];
}
