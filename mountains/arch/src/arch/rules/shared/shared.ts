/**
 * Public surface of the rule fixtures.
 *
 * The fixtures are production data: `arch:explain` renders a good/bad example
 * by running the rule on these in-memory repos. The file is reachable only
 * through this door, so production never imports a `.test`-named module.
 */

import type { PerTreeFixtureKey, RuleFixture } from "./rule-fixtures.js";
import { RULE_FIXTURES as RULE_FIXTURE_MAP } from "./rule-fixtures.js";

export { N3_CONCEPT_FIXTURES, N3_FIXTURE_CONCEPTS } from "./concept-fixtures.js";
export type { FixtureCase, RuleFixture } from "./rule-fixtures.js";

/** Looks up a per-tree fixture by untrusted rule id. */
export function ruleFixtureFor(rule: string): RuleFixture | undefined {
  return Object.hasOwn(RULE_FIXTURE_MAP, rule)
    ? RULE_FIXTURE_MAP[rule as PerTreeFixtureKey]
    : undefined;
}
export {
  FIXTURE_MANIFEST,
  RULE_FIXTURES,
  runRuleOnFixture,
  V6B_DOOR_FIXTURES,
  withFixtureGraph,
  withFixtureIndex,
} from "./rule-fixtures.js";
export {
  FIXTURE_FOLDER_LEXICON,
  fixtureLexicon,
  N4_FOLDER_FIXTURES,
} from "./rule-lexicon-fixtures.js";
