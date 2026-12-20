# Review Advisories

> Published limits, generated from the final review's structured findings. These findings are advisory: acceptance did not require them to be applied, and they are recorded here rather than silently dropped.

### [coverage-gap] coverage.rule.G7.reason (published unchecked.md)

- Severity: advisory
- Finding: The ledger reason still reads 'no checker implementation (owner: knip)'. knip is configured and has an implementation; the actual gap is that no package script or CI step wires it, as ARCH-006 and the Q-005 resolution state. The published unchecked.md contradicts the charter. This repeats a prior advisory and remains unfixed.
- Required change: Use 'delegated to knip; configured but not wired (no package script or CI step)' for G7 so unchecked.md agrees with ARCH-006.

### [contract] openQuestions[ARCH-Q-005].resolution (rendered open-questions.md, ARCH-Q-005)

- Severity: advisory
- Finding: The one-line resolution says the report/review/delegated rules remain 'unchecked or review-enforced'. G6 is a report rule delegated to Biome's 600-line lint, which the CI lint step runs; it is neither unchecked nor review-enforced. ARCH-006's implementationConsequences states this correctly, but the published open-questions.md summary does not, so the two artifacts can be read as disagreeing about G6.
- Required change: Name the exceptions in the summary: rules outside the architecture checker's blocking verdict are G3 (metric), G6 (Biome-enforced), G7 (delegated to knip, unwired), and M-2/M-7/S-3 (review-only).

### [contract] decisions.ARCH-004.implementationConsequences[2] (rendered decision ARCH-004)

- Severity: advisory
- Finding: The replacement sentence 'Refuse to overwrite a README without the marker or any pre-existing planned target path' can be read as refusing a pre-existing planned target path even when the marker README is present. publishArchitectureArtifacts overwrites planned paths whenever README carries the marker; only a first publication (no generated README) refuses pre-existing planned paths. The prior first-publication problem is fixed, but the new wording has the opposite ambiguity.
- Required change: Scope the second clause to the no-README case, e.g. 'refuse a foreign README; on first publication refuse any pre-existing planned target path; with the marker present, overwrite only planned paths.'
