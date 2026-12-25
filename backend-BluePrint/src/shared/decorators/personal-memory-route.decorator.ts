import { SetMetadata } from '@nestjs/common';

export const IS_PERSONAL_MEMORY_ROUTE_KEY = 'isPersonalMemoryRoute';

/**
 * Marks narrow user-scoped personal memory endpoints (/api/v1/ai-memory) so read-only pilot
 * employees (`can_write = false`) can manage ONLY their own personal ИВА preferences and notes.
 * Warehouse write operations remain strictly blocked by UserAccessPolicyGuard.
 */
export const PersonalMemoryRoute = () => SetMetadata(IS_PERSONAL_MEMORY_ROUTE_KEY, true);
