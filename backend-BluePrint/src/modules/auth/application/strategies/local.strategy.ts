import { BadRequestException, Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Request } from 'express';
import { Strategy } from 'passport-local';
import { User } from '../../domain/entities/user.entity';
import { LoginDto } from '../dto/login.dto';
import { AuthService } from '../services/auth.service';

/**
 * LocalStrategy — email + password authentication.
 *
 * Uses passReqToCallback to read tenantSlug from the request body,
 * since Passport's default LocalStrategy only forwards email + password.
 */
@Injectable()
export class LocalStrategy extends PassportStrategy(Strategy, 'local') {
  constructor(private readonly authService: AuthService) {
    super({
      usernameField: 'email',
      passwordField: 'password',
      passReqToCallback: true,
    });
  }

  async validate(req: Request, email: string, password: string): Promise<User> {
    const { tenantSlug, code } = req.body as LoginDto;
    if (
      typeof email !== 'string' ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== 'string' ||
      password.length < 6 ||
      password.length > 1024 ||
      typeof tenantSlug !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(tenantSlug) ||
      (code !== undefined && (typeof code !== 'string' || code.length > 32))
    ) {
      throw new BadRequestException('Invalid login input');
    }
    return this.authService.validateUser(email.trim().toLowerCase(), password, tenantSlug, code);
  }
}
