import { Test, TestingModule } from '@nestjs/testing';
import { Request } from 'express';
import { AppException } from '../../../../../shared/exceptions/app.exception';
import { Role } from '../../../../../shared/types/role.enum';
import { User } from '../../../domain/entities/user.entity';
import { AuthService } from '../../services/auth.service';
import { MobilePinStrategy } from '../mobile-pin.strategy';

const makeWorker = (): User =>
  Object.assign(new User(), {
    id: 'worker-uuid',
    tenantId: 'tenant-uuid',
    email: 'worker@acme.com',
    role: Role.WORKER,
    isActive: true,
  });

describe('MobilePinStrategy', () => {
  let strategy: MobilePinStrategy;
  let authService: jest.Mocked<Pick<AuthService, 'validatePin'>>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MobilePinStrategy,
        {
          provide: AuthService,
          useValue: { validatePin: jest.fn() },
        },
      ],
    }).compile();

    strategy = module.get<MobilePinStrategy>(MobilePinStrategy);
    authService = module.get(AuthService);
  });

  it('forwards email, pin and tenantSlug to AuthService.validatePin', async () => {
    const worker = makeWorker();
    (authService.validatePin as jest.Mock).mockResolvedValueOnce(worker);
    const req = { body: { tenantSlug: 'acme' } } as Request;

    const result = await strategy.validate(req, 'worker@acme.com', '1234');

    expect(authService.validatePin).toHaveBeenCalledWith('worker@acme.com', '1234', 'acme');
    expect(result).toBe(worker);
  });

  it('propagates 403 forbidden for non-WORKER roles', async () => {
    (authService.validatePin as jest.Mock).mockRejectedValueOnce(
      AppException.forbidden('PIN authentication is only available for warehouse workers'),
    );
    const req = { body: { tenantSlug: 'acme' } } as Request;

    await expect(strategy.validate(req, 'manager@acme.com', '1234')).rejects.toThrow(AppException);
  });

  it('propagates 401 unauthorized for invalid PIN', async () => {
    (authService.validatePin as jest.Mock).mockRejectedValueOnce(
      AppException.unauthorized('Invalid credentials'),
    );
    const req = { body: { tenantSlug: 'acme' } } as Request;

    await expect(strategy.validate(req, 'worker@acme.com', '9999')).rejects.toThrow(AppException);
  });

  it('rejects non-numeric PIN before database lookup', async () => {
    const req = { body: { tenantSlug: 'acme' } } as Request;
    await expect(strategy.validate(req, 'worker@acme.com', '12ab')).rejects.toThrow(
      'Invalid PIN login input',
    );
    expect(authService.validatePin).not.toHaveBeenCalled();
  });
});
