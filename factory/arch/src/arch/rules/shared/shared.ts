/**
 * Public surface of the rule fixtures.
 *
 * The fixtures are production data: `arch:explain` renders a good/bad example
 * by running the rule on these in-memory repos. The file is reachable only
 * through this door, so production never imports a `.test`-named module.
 */

export type { FixtureCase, RuleFixture } from "./rule-fixtures.js";
export {
  FIXTURE_MANIFEST,
  fixtureRuleContext,
  N3_CONCEPT_FIXTURES,
  N3_FIXTURE_CONCEPTS,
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
