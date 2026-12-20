import type { ConceptEntry } from "@mountains/policy";
import type { FixtureCase } from "./rule-fixtures.js";

const OWNER_FRONT_DOOR = "src/contracts/owner/owner.ts";

/** N-3 fixture roster: the shared fixture owner kept aligned with other rule fixtures. */
export const N3_FIXTURE_CONCEPTS: readonly ConceptEntry[] = [
  {
    concept: "owner identity",
    ownerPath: "src/contracts/owner/owner.ts",
    symbols: ["Owner", "createOwner"],
    status: "aligned",
  },
];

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

export type PerTreeFixtureKey =
  | "G1"
  | "G2"
  | "G4"
  | "G5"
  | "G8"
  | "S-5"
  | "S-6"
  | "S-9"
  | "V-4"
  | "V-6"
  | "V-6b"
  | "N-1"
  | "N-3"
  | "N-4"
  | "N-5"
  | "M-6"
  | "T-1"
  | "T-2"
  | "T-3";
