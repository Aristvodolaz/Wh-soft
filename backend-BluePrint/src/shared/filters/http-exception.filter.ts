import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { DomainException } from '../exceptions/domain.exception';
import { ruMessage } from '../exceptions/ru-message';
import { ruValidation } from '../exceptions/ru-validation';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_SERVER_ERROR';
    let message: string | string[] = 'Internal server error';
    let details: unknown = undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const res = exceptionResponse as Record<string, unknown>;
        code = (res['code'] as string) || 'HTTP_EXCEPTION';
        message = (res['message'] as string | string[]) || exception.message;
        details = res['details'];
      } else {
        message = exception.message;
        code = 'HTTP_EXCEPTION';
      }
    } else if (exception instanceof DomainException) {
      status = HttpStatus.BAD_REQUEST;
      code = exception.code;
      message = exception.message;
    } else if ((exception as { code?: unknown } | null)?.code === 'IV001') {
      // enforce_plan_limit() trigger: the organisation reached the count its plan allows.
      const { message: limit, detail } = exception as { message: string; detail?: string };
      const users = limit.includes('PLAN_USER_LIMIT');
      status = HttpStatus.CONFLICT;
      code = users ? 'PLAN_USER_LIMIT' : 'PLAN_WAREHOUSE_LIMIT';
      message = `Достигнут предел тарифа: ${users ? 'активных пользователей' : 'складов'} — ${detail}. Чтобы добавить ещё, смените тариф.`;
      details = { limit: Number(detail) };
    } else if ((exception as { code?: unknown } | null)?.code === 'IV002') {
      // enforce_cell_capacity() trigger: the goods do not fit the cell by weight or volume.
      status = HttpStatus.UNPROCESSABLE_ENTITY;
      code = 'CELL_CAPACITY';
      message = (exception as Error).message;
    } else if (
      ['40P01', '40001'].includes(String((exception as { code?: unknown } | null)?.code))
    ) {
      // Deadlock or serialization failure: the transaction was rolled back, a repeat will pass.
      status = HttpStatus.CONFLICT;
      code = 'CONCURRENT_CHANGE';
      message = 'Данные изменились одновременно с вашим действием. Повторите ещё раз.';
    } else if (
      ['22003', '22021', '22007', '22008', '22P02'].includes(
        String((exception as { code?: unknown } | null)?.code),
      )
    ) {
      // The database cannot store such a value: too large a number, a zero byte, an unknown status or date.
      status = HttpStatus.UNPROCESSABLE_ENTITY;
      code = 'INVALID_VALUE';
      message = 'Недопустимое значение в запросе. Проверьте числа, даты и текст.';
      this.logger.warn(`Refused by the database: ${(exception as Error).message}`);
    } else if (exception instanceof Error) {
      this.logger.error(`Unhandled error: ${exception.message}`, exception.stack);
    }

    const errorResponse = {
      success: false,
      statusCode: status,
      code,
      message: Array.isArray(message) ? message.map(ruValidation) : ruMessage(message),
      ...(details ? { details } : {}),
      timestamp: new Date().toISOString(),
      path: request.url,
    };

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.url.split('?')[0]} ${status}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    response.status(status).json(errorResponse);
  }
}
