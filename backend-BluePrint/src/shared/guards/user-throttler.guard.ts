import { createSecretKey, KeyObject } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';

/**
 * Counts requests per signed-in user, and per address for everyone else (login included). A whole
 * warehouse works behind one address, so an address limit alone would stop honest users.
 * The signature is verified here because this guard runs before JwtAuthGuard: a made-up token must
 * not open a fresh counter.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  private readonly jwt = new JwtService({});
  private key?: KeyObject;
  @Inject(ConfigService) private readonly config: ConfigService;

  protected async getTracker(req: Record<string, any>): Promise<string> {
    const [scheme, token] = String(req.headers?.authorization ?? '').split(' ');
    if (/^bearer$/i.test(scheme) && token) {
      try {
        // A ready key is much cheaper than a string: see JwtStrategy.
        this.key ??= createSecretKey(Buffer.from(this.config.getOrThrow<string>('jwt.secret')));
        const { sub } = this.jwt.verify(token, { secret: this.key as unknown as string });
        if (sub) return `user:${sub}`;
      } catch {
        // expired or forged: count by address
      }
    }
    return req.ip;
  }
}
