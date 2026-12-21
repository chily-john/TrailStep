interface InteractiveContinueOptions {
  /** Actual human turns observed in the interactive session; required by steps that require a human turn. */
  readonly humanTurns?: number;
}

export type ContinueCommandArgs =
  | ({ readonly mode: "select" } & InteractiveContinueOptions)
  | {
      readonly mode: "run";
      readonly runNameOrRunDir: string;
      readonly background?: boolean;
      readonly machineJson?: boolean;
    }
  | ({ readonly mode: "interactive-file"; readonly path: string } & InteractiveContinueOptions)
  | ({ readonly mode: "session-file"; readonly path: string } & InteractiveContinueOptions)
  | ({ readonly mode: "json-file"; readonly path: string } & InteractiveContinueOptions)
  | ({ readonly mode: "json"; readonly json: string } & InteractiveContinueOptions);
