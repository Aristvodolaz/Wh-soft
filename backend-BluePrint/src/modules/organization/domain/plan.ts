import { SubscriptionStatus } from './subscription-state';

/** The four optimisation modules of the business plan. */
export enum PlanModule {
  REPLENISHMENT = 'REPLENISHMENT',
  SLOTTING = 'SLOTTING',
  WORKFORCE = 'WORKFORCE',
  LOADING = 'LOADING',
}

export const PLAN_MODULES: readonly PlanModule[] = Object.values(PlanModule);

/** Price list, business plan table 5. null = unlimited. */
export const PLAN_TERMS = {
  /** «Базовый» */
  STARTER: { maxUsers: 10, maxWarehouses: 1, maxModules: 2 },
  /** «Расширенный» */
  BUSINESS: { maxUsers: 50, maxWarehouses: 1, maxModules: 4 },
  /** «Корпоративный» */
  ENTERPRISE: { maxUsers: null, maxWarehouses: null, maxModules: 4 },
} as const;

export type AssignablePlan = keyof typeof PLAN_TERMS;
export const ASSIGNABLE_PLANS = Object.keys(PLAN_TERMS) as AssignablePlan[];

/** The trial shows every module. `modules` null = the plan does not restrict them. */
export function allowedModules(
  modules: unknown,
  status: SubscriptionStatus,
): readonly PlanModule[] {
  if (status === SubscriptionStatus.TRIAL || modules == null) return PLAN_MODULES;
  return Array.isArray(modules) ? PLAN_MODULES.filter((m) => modules.includes(m)) : [];
}
