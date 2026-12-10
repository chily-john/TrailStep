import type { WorkflowRegistryScope } from "../../../../workflows/registry/registry.js";
import type { AddRegistryTarget } from "../source/source.js";

export interface AddRegistration {
  readonly registryTarget: AddRegistryTarget;
  readonly name: string;
}

export interface RegistrationConflict {
  readonly namespace: string;
  readonly registration: AddRegistration;
  readonly existingScope: WorkflowRegistryScope;
}

export type AddRegistrationPlan =
  | {
      readonly status: "ready";
      readonly namespace: string;
      readonly registrations: readonly AddRegistration[];
      readonly registrationConflicts: readonly RegistrationConflict[];
      readonly successfulRegistrations: readonly AddRegistration[];
      readonly skippedConflicts: number;
    }
  | { readonly status: "cancelled" };
