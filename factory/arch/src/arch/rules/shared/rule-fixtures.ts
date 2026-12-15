import { join } from "node:path";
import { type ArchGraph, buildFixtureGraph, buildGraph } from "../../engine/engine.js";
import { type ArchManifest, type ConceptEntry, manifest } from "../../manifest.js";
import {
  buildRuleIndex,
  type Diagnostic,
  type RuleContext,
  type RuleIndex,
} from "../kernel/kernel.js";
import {
  isStrictRuleId,
  type PerTreeRuleId,
  REPORT_RULE_IMPLEMENTATIONS,
  STRICT_RULE_IMPLEMENTATIONS,
} from "../pipeline/pipeline.js";
import { FACTS_FIXTURES } from "./facts-fixtures.js";
import { FIXTURE_FOLDER_LEXICON, N4_FOLDER_FIXTURES } from "./rule-lexicon-fixtures.js";
import { TEST_QUALITY_FIXTURES } from "./test-quality-fixtures.js";

/**
 * N-3's fixture roster. It describes the shared fixture owner so every other
 * rule fixture (and `report.test.ts`'s clean trees) stays aligned; the N-3
 * pass/fail pair and the targeted rule tests override it where needed.
 */
export const N3_FIXTURE_CONCEPTS: readonly ConceptEntry[] = [
  {
    concept: "owner identity",
    ownerPath: "src/contracts/owner/owner.ts",
    symbols: ["Owner", "createOwner"],
    status: "aligned",
  },
];

/**
 * A fixture-only manifest. The group names stay the real ones (so the typed
 * manifest stays honest); the roots are fixture paths, and the conventions are
 * inherited from the production manifest. Tests are exempt from the portability
 * scan, so naming real groups here is deliberate.
 */
export const FIXTURE_MANIFEST: ArchManifest = {
  ...manifest,
  ranks: [
    {
      rank: 0,
      docGroups: ["json", "contracts"],
      forbiddenPeers: [],
      groups: [
        { name: "json", root: "src/json", targetGroup: "json" },
        { name: "contracts", root: "src/contracts", targetGroup: "contracts" },
      ],
    },
    {
      rank: 1,
      docGroups: ["authoring"],
      forbiddenPeers: [],
      groups: [{ name: "authoring", root: "src/authoring", targetGroup: "authoring" }],
    },
    {
      rank: 2,
      docGroups: ["providers", "run-store"],
      forbiddenPeers: [{ from: "providers", to: "run-store" }],
      groups: [
        { name: "providers", root: "src/providers", targetGroup: "providers" },
        { name: "runs", root: "src/runs", targetGroup: "run-store" },
      ],
    },
    {
      rank: 3,
      docGroups: ["execution", "evidence"],
      forbiddenPeers: [{ from: "execution", to: "evidence" }],
      groups: [
        { name: "runtime", root: "src/runtime", targetGroup: "execution" },
        { name: "agent-execution", root: "src/agent-execution", targetGroup: "execution" },
        // A fixture-only folder for the execution ↔ evidence exclusion; no
        // production group is declared here.
        { name: "evidence", root: "src/evidence", targetGroup: "evidence" },
      ],
    },
  ],
  unrankedGroups: [],
  typeOnlyFamilies: ["src/contracts/typed-family"],
  contractFamilyRoots: ["src/contracts/pending-family"],
  concepts: N3_FIXTURE_CONCEPTS,
  facts: [
    {
      name: "owner record",
      artifact: "owner.json",
      writers: ["src/contracts/owner/owner.ts"],
      readers: ["src/contracts/owner/owner.ts"],
    },
  ],
  ruleHomes: [],
  folderLexicon: FIXTURE_FOLDER_LEXICON,
  exemptions: [],
  demotions: [],
};

export interface FixtureCase {
  readonly files: Readonly<Record<string, string>>;
  readonly includeTests?: boolean;
}

export interface RuleFixture {
  readonly pass: FixtureCase;
  readonly fail: FixtureCase;
}

function numberedFiles(folder: string, count: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let index = 1; index <= count; index += 1) {
    const name = `part-${String(index).padStart(2, "0")}`;
    files[`${folder}/${name}.ts`] = `export const ${name.replace("-", "_")} = ${index};\n`;
  }
  return files;
}

/** One colocated `<stem>.test.ts` per numbered production file (T-1 shape). */
function numberedTests(folder: string, count: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let index = 1; index <= count; index += 1) {
    const name = `part-${String(index).padStart(2, "0")}`;
    files[`${folder}/${name}.test.ts`] =
      `export const ${name.replace("-", "_")}_test = ${index};\n`;
  }
  return files;
}

const OWNER_FRONT_DOOR = "src/contracts/owner/owner.ts";
const OWNER_PRIVATE = "src/contracts/owner/private.ts";
const TYPED_FRONT_DOOR = "src/contracts/typed-family/typed-family.types.ts";
const PENDING_FRONT_DOOR = "src/contracts/pending-family/pending-family.types.ts";

/**
 * V-6b's door shapes. `owned` declares its symbol; `siblingReexport` surfaces a
 * declaration from a file under the same folder (owned); `ownFolderIntermediate`
 * reaches that declaration through a same-folder barrel (also owned). The
 * barrels only re-export from outside the folder; `transitiveBarrel` hides that
 * outside target behind an in-folder sibling (the PA3 case);
 * `defaultImportedIdentifier` exports an imported default; `chainCycle` closes a
 * re-export loop. `emptyDoor` exports nothing. The report rule's pass/fail pair
 * uses `owned` and `singleNameBarrel`; the other bad cases are asserted by the
 * rule's own tests.
 */
export const V6B_DOOR_FIXTURES = {
  owned: {
    files: {
      [OWNER_FRONT_DOOR]: "export const owner = 1;\n",
    },
  },
  siblingReexport: {
    files: {
      [OWNER_FRONT_DOOR]: 'export { impl } from "./impl.js";\n',
      "src/contracts/owner/impl.ts": "export const impl = 1;\n",
    },
  },
  ownFolderIntermediate: {
    files: {
      [OWNER_FRONT_DOOR]: 'export { impl } from "./middle.js";\n',
      "src/contracts/owner/middle.ts": 'export { impl } from "./impl.js";\n',
      "src/contracts/owner/impl.ts": "export const impl = 1;\n",
    },
  },
  transitiveBarrel: {
    files: {
      [OWNER_FRONT_DOOR]: 'export { shape } from "./sibling.js";\n',
      "src/contracts/owner/sibling.ts": 'export { shape } from "../../json/shape.js";\n',
      "src/json/shape.ts": "export const shape = 1;\n",
    },
  },
  starTransitiveBarrel: {
    files: {
      [OWNER_FRONT_DOOR]: 'export * from "./sibling.js";\n',
      "src/contracts/owner/sibling.ts": 'export * from "../../json/shape.js";\n',
      "src/json/shape.ts": "export const shape = 1;\n",
    },
  },
  defaultImportedIdentifier: {
    files: {
      [OWNER_FRONT_DOOR]: 'import { shape } from "../../json/shape.js";\nexport default shape;\n',
      "src/json/shape.ts": "export const shape = 1;\n",
    },
  },
  defaultImportIdentifier: {
    files: {
      [OWNER_FRONT_DOOR]: 'import shape from "../../json/shape.js";\nexport default shape;\n',
      "src/json/shape.ts": "const shape = 1;\nexport default shape;\n",
    },
  },
  chainCycle: {
    files: {
      [OWNER_FRONT_DOOR]: 'export { owner } from "./a.js";\n',
      "src/contracts/owner/a.ts": 'export { owner } from "./b.js";\n',
      "src/contracts/owner/b.ts": 'export { owner } from "./a.js";\n',
    },
  },
  singleNameBarrel: {
    files: {
      [OWNER_FRONT_DOOR]: 'export { shape } from "../../json/shape.js";\n',
      "src/json/shape.ts": "export const shape = 1;\n",
    },
  },
  starBarrel: {
    files: {
      [OWNER_FRONT_DOOR]: 'export * from "../../json/shape.js";\n',
      "src/json/shape.ts": "export const shape = 1;\n",
    },
  },
  typeBarrel: {
    files: {
      [OWNER_FRONT_DOOR]: 'export type { Shape } from "../../json/shape.js";\n',
      "src/json/shape.ts": "export type Shape = number;\n",
    },
  },
  emptyDoor: {
    files: {
      [OWNER_FRONT_DOOR]: "",
    },
  },
} as const satisfies Readonly<Record<string, FixtureCase>>;

export const N3_CONCEPT_FIXTURES = {
  aligned: {
    files: {
      [OWNER_FRONT_DOOR]:
        'export interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n\nexport function createOwner(): Owner {\n  return { id: "1", name: "owner", kind: "fixture" };\n}\n',
    },
  },
  duplicateName: {
    files: {
      [OWNER_FRONT_DOOR]:
        'export interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n\nexport function createOwner(): Owner {\n  return { id: "1", name: "owner", kind: "fixture" };\n}\n',
      "src/contracts/other/other.ts":
        "export interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n",
    },
  },
  missingSymbol: {
    files: {
      [OWNER_FRONT_DOOR]:
        "export interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n",
    },
  },
  ownerMissing: {
    files: {
      "src/contracts/other/other.ts": "export const other = 1;\n",
    },
  },
  overlap: {
    files: {
      [OWNER_FRONT_DOOR]:
        'export interface Owner {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n\nexport function createOwner(): Owner {\n  return { id: "1", name: "owner", kind: "fixture" };\n}\n',
      "src/contracts/other/other.ts":
        "export interface OwnerCopy {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n",
    },
  },
  sameModuleVariants: {
    files: {
      [OWNER_FRONT_DOOR]:
        'export function createOwner(): { readonly id: string } {\n  return { id: "1" };\n}\n',
      "src/contracts/other/other.ts":
        "export interface OwnerInput {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n\nexport interface OwnerResolved {\n  readonly id: string;\n  readonly name: string;\n  readonly kind: string;\n}\n",
    },
  },
} as const satisfies Readonly<Record<string, FixtureCase>>;

export const RULE_FIXTURES: Readonly<Record<PerTreeRuleId, RuleFixture>> = {
  G1: {
    pass: {
      files: {
        "src/json/json.ts": "export const json = 1;\n",
        "src/contracts/contracts.ts":
          'import { json } from "../json/json.js";\nexport const contracts = json;\n',
      },
    },
    fail: {
      files: {
        "src/json/json.ts":
          'import { contracts } from "../contracts/contracts.js";\nexport const json = contracts;\n',
        "src/contracts/contracts.ts":
          'import { json } from "../json/json.js";\nexport const contracts = json;\n',
      },
    },
  },
  G2: {
    pass: {
      files: {
        "src/json/json.ts": "export const json = 1;\n",
        "src/contracts/contracts.ts":
          'import { json } from "../json/json.js";\nexport const contracts = json;\n',
      },
    },
    fail: {
      files: {
        "src/json/json.ts":
          'import { contracts } from "../contracts/contracts.js";\nexport const json = contracts;\n',
        "src/contracts/contracts.ts": "export const contracts = 1;\n",
      },
    },
  },
  G4: {
    // Regression fixture: the owner imports its own private sibling and exactly
    // one sibling area reaches in. The intra-owner edge must not count toward
    // the NCA span, so this is a pass (a single reach-in is a G8 case).
    pass: {
      files: {
        "src/runtime/scope/helper/helper.ts":
          'import { helperValue } from "./private.js";\nexport const helper = helperValue;\n',
        "src/runtime/scope/helper/private.ts": "export const helperValue = 1;\n",
        "src/runtime/scope/alpha/a.ts":
          'import { helperValue } from "../helper/private.js";\nexport const a = helperValue;\n',
      },
    },
    fail: {
      files: {
        "src/runtime/scope/helper/private.ts": "export const helper = 1;\n",
        "src/runtime/scope/alpha/a.ts":
          'import { helper } from "../helper/private.js";\nexport const a = helper;\n',
        "src/runtime/scope/beta/b.ts":
          'import { helper } from "../helper/private.js";\nexport const b = helper;\n',
      },
    },
  },
  G5: {
    // Both classes in one pair: the band root (`src/runtime`, 12 logical
    // children) and the owner folder (`wide`, 8 logical children: 8 production
    // files whose colocated tests never add a child).
    pass: {
      includeTests: true,
      files: {
        "src/runtime/runtime.ts": "export const runtime = 1;\n",
        ...numberedFiles("src/runtime", 10),
        ...numberedFiles("src/runtime/wide", 8),
        ...numberedTests("src/runtime/wide", 8),
      },
    },
    // 13 logical children at the band root (1 door + 1 folder + 11 files) and
    // 9 at the owner folder: one diagnostic per class.
    fail: {
      includeTests: true,
      files: {
        "src/runtime/runtime.ts": "export const runtime = 1;\n",
        ...numberedFiles("src/runtime", 11),
        ...numberedFiles("src/runtime/wide", 9),
      },
    },
  },
  G8: {
    pass: {
      files: {
        [OWNER_FRONT_DOOR]: "export const owner = 1;\n",
        [OWNER_PRIVATE]: "export const privateValue = 1;\n",
        [TYPED_FRONT_DOOR]: "export type Typed = { value: number };\n",
        [PENDING_FRONT_DOOR]: "export type Pending = { value: number };\n",
        "src/authoring/consumer.ts":
          'import { owner } from "../contracts/owner/owner.js";\n' +
          'import type { Typed } from "../contracts/typed-family/typed-family.types.js";\n' +
          'import type { Pending } from "../contracts/pending-family/pending-family.types.js";\n' +
          "export const consumer: Typed & Pending = { value: owner };\n",
        "src/authoring/consumer.test.ts":
          'import { privateValue } from "../contracts/owner/private.js";\nexport const seen = privateValue;\n',
      },
    },
    fail: {
      files: {
        [OWNER_FRONT_DOOR]: "export const owner = 1;\n",
        [OWNER_PRIVATE]: "export const privateValue = 1;\n",
        "src/authoring/consumer.ts":
          'import { privateValue } from "../contracts/owner/private.js";\nexport const consumer = privateValue;\n',
      },
    },
  },
  "S-5": {
    pass: {
      files: {
        "src/runtime/capability/capability.ts": "export const capability = 1;\n",
      },
    },
    fail: {
      files: {
        "src/runtime/utils/utils.ts": "export const helper = 1;\n",
      },
    },
  },
  "S-6": {
    pass: {
      files: {
        "src/runtime/internal/capability/capability.ts":
          'import { policy } from "../policy/policy.js";\nexport const capability = policy;\n',
        "src/runtime/internal/policy/policy.ts": "export const policy = 1;\n",
      },
    },
    fail: {
      files: {
        "src/runtime/api/public.ts": "export const publicValue = 1;\n",
        "src/runtime/internal/capability/capability.ts":
          'import { publicValue } from "../../api/public.js";\nexport const capability = publicValue;\n',
      },
    },
  },
  "S-9": {
    pass: {
      files: {
        "src/runtime/runtime.ts": "export const runtime = 1;\n",
        "src/runtime/level/level.ts": "export const level = 1;\n",
        "src/runtime/level/only-child/only-child.ts": "export const child = 1;\n",
      },
    },
    fail: {
      files: {
        "src/runtime/runtime.ts": "export const runtime = 1;\n",
        "src/runtime/level/only-child/only-child.ts": "export const child = 1;\n",
      },
    },
  },
  "V-4": {
    pass: {
      // The folder already carries the prefix: three `scheduler-*.ts` files in
      // `scheduler/` mean the folder exists, so `scheduler/scheduler-a.ts` is
      // not a missing level (P2-2's false-positive class).
      files: {
        "src/runtime/scheduler/scheduler.ts": "export const scheduler = 1;\n",
        "src/runtime/scheduler/scheduler-a.ts": "export const a = 1;\n",
        "src/runtime/scheduler/scheduler-b.ts": "export const b = 1;\n",
        "src/runtime/scheduler/scheduler-c.ts": "export const c = 1;\n",
      },
    },
    fail: {
      // The doc's literal case: scheduler-*.ts in a folder that does not carry
      // the prefix (`runtime/run-workflow`), so `scheduler/` is missing.
      files: {
        "src/runtime/run-workflow/run-workflow.ts": "export const workflow = 1;\n",
        "src/runtime/run-workflow/scheduler-a.ts": "export const a = 1;\n",
        "src/runtime/run-workflow/scheduler-b.ts": "export const b = 1;\n",
        "src/runtime/run-workflow/scheduler-c.ts": "export const c = 1;\n",
      },
    },
  },
  "V-6": {
    pass: {
      files: {
        "src/runtime/owner/owner.ts": "export const owner = 1;\n",
      },
    },
    fail: {
      files: {
        "src/runtime/owner/private.ts": "export const privateValue = 1;\n",
      },
    },
  },
  "V-6b": {
    pass: V6B_DOOR_FIXTURES.owned,
    fail: V6B_DOOR_FIXTURES.singleNameBarrel,
  },
  "N-3": {
    pass: N3_CONCEPT_FIXTURES.aligned,
    fail: N3_CONCEPT_FIXTURES.duplicateName,
  },
  "N-4": {
    pass: N4_FOLDER_FIXTURES.lexiconHit,
    fail: N4_FOLDER_FIXTURES.undeclared,
  },
  "N-1": {
    pass: {
      files: {
        "src/index.ts": "export const root = 1;\n",
        "src/runtime/owner/owner.ts": "export const owner = 1;\n",
      },
    },
    fail: {
      files: {
        "src/runtime/helpers.ts": "export const helpers = 1;\n",
      },
    },
  },
  "M-6": {
    pass: {
      files: {
        "src/runtime/internal/capability/capability.ts":
          "export const readHome = (env: { HOME?: string }): string | undefined => env.HOME;\n",
      },
    },
    fail: {
      files: {
        "src/runtime/internal/capability/capability.ts": "export const home = process.env.HOME;\n",
      },
    },
  },
  "T-1": {
    pass: {
      includeTests: true,
      files: {
        "src/runtime/owner/owner.ts": "export const owner = 1;\n",
        "src/runtime/owner/owner.test.ts":
          'import { owner } from "./owner.js";\nexport const t = owner;\n',
      },
    },
    fail: {
      includeTests: true,
      files: {
        "src/runtime/owner/owner.ts": "export const owner = 1;\n",
        "src/authoring/owner.test.ts":
          'import { owner } from "../runtime/owner/owner.js";\nexport const t = owner;\n',
      },
    },
  },
  "T-2": {
    pass: {
      includeTests: true,
      files: {
        "src/runtime/owner/owner.ts": "export const owner = 1;\n",
        "src/runtime/owner/owner.test.ts":
          'import { owner } from "./owner.js";\nexport const t = owner;\n',
      },
    },
    fail: {
      includeTests: true,
      files: {
        "src/contracts/contracts.ts": "export const contracts = 1;\n",
        "src/providers/providers.ts": "export const providers = 1;\n",
        // No unit anywhere and two foreign §8.1 groups touched: cross-cutting.
        "src/runtime/integration.test.ts":
          'import { contracts } from "../contracts/contracts.js";\n' +
          'import { providers } from "../providers/providers.js";\n' +
          "export const t = contracts + providers;\n",
      },
    },
  },
  ...TEST_QUALITY_FIXTURES,
  ...FACTS_FIXTURES,
};

/** The in-memory read seam: fixture rules never read the real filesystem. */
function fixtureRuleContext(fixture: FixtureCase): RuleContext {
  return { readSource: (filePath: string) => fixture.files[filePath] };
}

/**
 * Reads one fixture's shared rule index (tests included) while the materialized
 * temp tree is alive. Measurement tests use it to assert logical children and
 * the separately reported test-child count directly; rules keep using
 * `runRuleOnFixture`.
 */
export function withFixtureGraph<T>(
  fixture: FixtureCase,
  read: (graph: ArchGraph) => T,
  manifestOverride: ArchManifest = FIXTURE_MANIFEST,
): T {
  const materialized = buildFixtureGraph({ files: fixture.files }, manifestOverride);
  try {
    return read(materialized.graph);
  } finally {
    materialized.cleanup();
  }
}

export function withFixtureIndex<T>(fixture: FixtureCase, read: (index: RuleIndex) => T): T {
  const materialized = buildFixtureGraph({ files: fixture.files }, FIXTURE_MANIFEST);
  try {
    const graph = buildGraph({
      projectRoot: materialized.projectRoot,
      tsconfig: join(materialized.projectRoot, "tsconfig.json"),
      manifest: FIXTURE_MANIFEST,
      includeTests: true,
    });
    return read(buildRuleIndex(graph, FIXTURE_MANIFEST));
  } finally {
    materialized.cleanup();
  }
}

/** Runs one per-tree rule against one fixture and returns only that rule's diagnostics. */
export function runRuleOnFixture(
  rule: PerTreeRuleId,
  fixture: FixtureCase,
  context: RuleContext = fixtureRuleContext(fixture),
  manifestOverride: ArchManifest = FIXTURE_MANIFEST,
): Diagnostic[] {
  const materialized = buildFixtureGraph({ files: fixture.files }, manifestOverride);
  try {
    const graph =
      fixture.includeTests === true
        ? buildGraph({
            projectRoot: materialized.projectRoot,
            tsconfig: join(materialized.projectRoot, "tsconfig.json"),
            manifest: manifestOverride,
            includeTests: true,
          })
        : materialized.graph;
    const implementation = isStrictRuleId(rule)
      ? STRICT_RULE_IMPLEMENTATIONS[rule]
      : REPORT_RULE_IMPLEMENTATIONS[rule];
    return implementation(graph, manifestOverride, context);
  } finally {
    materialized.cleanup();
  }
}
