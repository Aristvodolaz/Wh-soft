import { of } from 'rxjs';
import { firstValueFrom } from 'rxjs';
import { TransformInterceptor } from './transform.interceptor';

function context(url: string) {
  return { switchToHttp: () => ({ getRequest: () => ({ originalUrl: url }) }) };
}

describe('TransformInterceptor', () => {
  const interceptor = new TransformInterceptor();

  it('leaves Prometheus text unwrapped and wraps a normal API payload', async () => {
    const next = { handle: () => of('wms_up 1\n') };
    const metrics = await firstValueFrom(
      interceptor.intercept(context('/api/metrics') as never, next as never),
    );
    expect(metrics).toBe('wms_up 1\n');
    expect(JSON.stringify(metrics)).not.toContain('"success"');

    const wrapped = await firstValueFrom(
      interceptor.intercept(context('/api/v1/ping') as never, next as never),
    );
    expect(wrapped).toEqual(expect.objectContaining({ success: true, data: 'wms_up 1\n' }));
  });
});
