import { SetMetadata } from '@nestjs/common';
import type { PlanModule } from '../../modules/organization/domain/plan';

export const ALLOW_WHEN_READ_ONLY_KEY = 'subscription:allowWhenReadOnly';
export const SKIP_SUBSCRIPTION_KEY = 'subscription:skip';
export const PLAN_MODULE_KEY = 'subscription:planModule';

/** The route belongs to an optimisation module that the organisation's plan must include. */
export const RequirePlanModule = (module: PlanModule) => SetMetadata(PLAN_MODULE_KEY, module);

/**
 * Marks a non-GET endpoint that only reads or exports (e.g. a POST report or export).
 * It stays available in READ_ONLY and EXPIRED. It is still refused in SUSPENDED and PENDING.
 */
export const AllowWhenReadOnly = () => SetMetadata(ALLOW_WHEN_READ_ONLY_KEY, true);

/**
 * Takes an endpoint out of the subscription check entirely. Only for routes that are not client
 * business access (auth session handling, platform administration, probes). Prefer AllowWhenReadOnly.
 */
export const SkipSubscription = () => SetMetadata(SKIP_SUBSCRIPTION_KEY, true);
