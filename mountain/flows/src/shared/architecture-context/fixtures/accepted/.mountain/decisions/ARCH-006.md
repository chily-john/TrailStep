# ARCH-006: Architecture-gate evidence is bounded to the checker-enforced rules

> Status: accepted decision record

- Origin: architect-derived

## Decision

Architecture-gate evidence is bounded to the rules its checkers actually enforce.
A zero entry for a review-only rule is not evidence that the rule holds.

## Rationale

The scorecard reports every declared rule key, but report-only and review-only
rules have no checker, so their zero entries cannot support a guarantee.

## Implementation consequences

- Name the enforced rule set in any architecture claim.
- Treat review-only rules as unenforced until a checker exists.
