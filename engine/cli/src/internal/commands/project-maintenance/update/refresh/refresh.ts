// Front door for everything `trailstep update` refreshes after a successful
// dependency update: recommended config and TrailStep skills.
export {
  applyRecommendedConfigApplications,
  confirmRecommendedConfigAdditions,
  planRecommendedConfigApplications,
  type RecommendedConfigApplication,
  recommendedConfigPackagesWithAdditions,
} from "./recommended-config.js";
export { refreshTrailStepSkillsAfterUpdate } from "./skill.js";
