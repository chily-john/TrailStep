import type { Document } from "@trailstep/authoring";
import type {
  ExploreStoryOutput,
  ImplementGreenOutput,
  WriteRedTestsOutput,
} from "../../../shared/step-io.types.js";

export interface ValidateStoryInput extends Record<string, unknown> {
  readonly currentStory: Document;
  readonly explorationBrief?: ExploreStoryOutput;
  readonly redTestSummary?: WriteRedTestsOutput;
  readonly implementationSummary?: ImplementGreenOutput;
  readonly attempt: number;
}
