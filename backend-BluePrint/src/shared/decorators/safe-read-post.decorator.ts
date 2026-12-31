import { SetMetadata } from '@nestjs/common';

export const IS_SAFE_READ_POST_KEY = 'isSafeReadPost';

/**
 * Marks a strictly read-only POST route (e.g. search queries sent in JSON body to keep
 * user text out of URL/access logs). Only exempts from USER_READ_ONLY verb blocking;
 * live tenant isolation, role guards, and warehouse read allowlists remain strictly enforced.
 */
export const SafeReadPost = () => SetMetadata(IS_SAFE_READ_POST_KEY, true);
