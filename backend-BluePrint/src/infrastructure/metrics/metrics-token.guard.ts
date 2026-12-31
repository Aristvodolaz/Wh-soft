import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';

/**
 * Monitoring credential for GET /metrics: `Authorization: Bearer <METRICS_TOKEN>`.
 * Digests are compared with timingSafeEqual, so the token length and content do not leak through timing.
 * With METRICS_TOKEN unset, every request is refused.
 */
@Injectable()
export class MetricsTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expected = process.env.METRICS_TOKEN;
    if (!expected) throw new UnauthorizedException('Metrics access is not configured');

    const header: string = context.switchToHttp().getRequest().headers.authorization ?? '';
    const presented = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
    if (!presented) throw new UnauthorizedException('Monitoring token required');

    const same = timingSafeEqual(sha256(presented), sha256(expected));
    if (!same) throw new UnauthorizedException('Invalid monitoring token');
    return true;
  }
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}
