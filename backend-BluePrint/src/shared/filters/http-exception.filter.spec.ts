import { ArgumentsHost } from '@nestjs/common';
import { HttpExceptionFilter } from './http-exception.filter';

function answer(error: unknown) {
  const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  new HttpExceptionFilter().catch(error, {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ url: '/x', method: 'POST' }),
    }),
  } as unknown as ArgumentsHost);
  return response.json.mock.calls[0][0];
}

describe('HttpExceptionFilter', () => {
  it.each(['40P01', '40001'])('asks to repeat when the database rolled back with %s', (code) => {
    expect(answer(Object.assign(new Error('deadlock detected'), { code }))).toMatchObject({
      statusCode: 409,
      code: 'CONCURRENT_CHANGE',
    });
  });
});
