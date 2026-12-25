import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PLATFORM_PERMISSION_KEY } from './platform-admin.guard';
import { PlatformController } from './platform.controller';
import { ActivateOrganizationDto, ChangeSubscriptionDto, ExtendTrialDto } from './platform.dto';
import { PlatformPermission } from '../domain/platform-permissions';

const errors = (cls: new () => object, v: object) =>
  validateSync(plainToInstance(cls, v)).map((e) => e.property);

describe('platform DTOs', () => {
  it('ActivateOrganizationDto: a bad IANA zone is a validation error, a good or missing one passes', () => {
    expect(errors(ActivateOrganizationDto, { timeZone: 'Mars/Olympus' })).toEqual(['timeZone']);
    expect(errors(ActivateOrganizationDto, { timeZone: 'Europe/Berlin' })).toEqual([]);
    expect(errors(ActivateOrganizationDto, {})).toEqual([]);
  });

  it('ChangeSubscriptionDto accepts only ACTIVE, READ_ONLY, SUSPENDED and needs a reason', () => {
    expect(errors(ChangeSubscriptionDto, { status: 'READ_ONLY', reason: 'billing' })).toEqual([]);
    expect(errors(ChangeSubscriptionDto, { status: 'EXPIRED', reason: 'billing' })).toEqual([
      'status',
    ]);
    expect(errors(ChangeSubscriptionDto, { status: 'ACTIVE', reason: '' })).toEqual(['reason']);
    expect(
      errors(ChangeSubscriptionDto, { status: 'ACTIVE', reason: 'ok ok', idempotencyKey: 'short' }),
    ).toEqual(['idempotencyKey']);
  });

  it('ExtendTrialDto accepts presets and ISO dates only', () => {
    expect(errors(ExtendTrialDto, { preset: 'MONTH_3', reason: 'pilot' })).toEqual([]);
    expect(errors(ExtendTrialDto, { until: '2027-06-15T00:00:00Z', reason: 'pilot' })).toEqual([]);
    expect(errors(ExtendTrialDto, { preset: 'DAYS_9', reason: 'pilot' })).toEqual(['preset']);
    expect(errors(ExtendTrialDto, { until: 'tomorrow', reason: 'pilot' })).toEqual(['until']);
  });
});

describe('PlatformController permissions', () => {
  const needs = (method: keyof PlatformController) =>
    Reflect.getMetadata(PLATFORM_PERMISSION_KEY, PlatformController.prototype[method]);

  it('each subscription route names its platform permission', () => {
    expect(needs('changeSubscription')).toBe(PlatformPermission.SUBSCRIPTIONS_MANAGE);
    expect(needs('resumeSubscription')).toBe(PlatformPermission.SUBSCRIPTIONS_MANAGE);
    expect(needs('extendTrial')).toBe(PlatformPermission.TRIALS_MANAGE);
    expect(needs('history')).toBe(PlatformPermission.SUBSCRIPTIONS_VIEW);
    expect(needs('organization')).toBe(PlatformPermission.ORGANIZATIONS_VIEW);
  });
});
