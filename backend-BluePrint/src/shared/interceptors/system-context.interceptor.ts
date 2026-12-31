import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Observable } from 'rxjs';
import { runAsSystem } from '../database/tenant-context';
import { hasPrefix } from '../guards/user-access-policy.guard';

/** Platform administration works across organisations; an invitation is found by its secret token. */
const SYSTEM_PREFIXES = ['platform', 'auth/invitations'];

/**
 * Opens the system database context for the controllers above. Interceptors run after all guards, so
 * PlatformAdminGuard has already confirmed the platform grant. Decided by controller, never by the request.
 */
@Injectable()
export class SystemContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!hasPrefix(Reflect.getMetadata(PATH_METADATA, context.getClass()), SYSTEM_PREFIXES))
      return next.handle();
    return new Observable((subscriber) => runAsSystem(() => next.handle().subscribe(subscriber)));
  }
}
