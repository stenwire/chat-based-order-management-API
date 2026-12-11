import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { FailureBody, isRawResponseRoute } from './response-envelope';

type HttpErrorBody = {
  message?: string | string[];
  statusCode?: number;
  error?: string;
  [detail: string]: unknown;
};

// Errors such as malformed JSON come from Express middleware, not Nest.
const isMiddlewareHttpError = (
  exception: unknown,
): exception is { statusCode: number; message: string } =>
  typeof (exception as { statusCode?: unknown })?.statusCode === 'number' &&
  typeof (exception as { message?: unknown })?.message === 'string';

export function statusOf(exception: unknown): number {
  if (exception instanceof HttpException) {
    return exception.getStatus();
  }
  if (isMiddlewareHttpError(exception)) {
    return exception.statusCode;
  }
  return HttpStatus.INTERNAL_SERVER_ERROR;
}

export function toFailureBody(exception: unknown, status: number): FailureBody {
  const outcome = status >= 500 ? 'error' : 'failed';

  if (!(exception instanceof HttpException)) {
    const message =
      status < 500 && isMiddlewareHttpError(exception)
        ? exception.message
        : 'Internal server error';
    return { status: outcome, message, data: null };
  }

  const body = exception.getResponse();
  if (typeof body === 'string') {
    return { status: outcome, message: body, data: null };
  }

  const { message, error, ...rest } = body as HttpErrorBody;
  const details = Object.fromEntries(
    Object.entries(rest).filter(([key]) => key !== 'statusCode'),
  );
  if (Array.isArray(message)) {
    return {
      status: outcome,
      message: 'Validation failed',
      data: { errors: message, ...details },
    };
  }

  return {
    status: outcome,
    message: message ?? error ?? exception.message,
    data: Object.keys(details).length ? details : null,
  };
}

// Nest's own error body, for routes that keep their original format.
export function toLegacyBody(exception: unknown, status: number): object {
  if (exception instanceof HttpException) {
    const body = exception.getResponse();
    return typeof body === 'string'
      ? { statusCode: status, message: body }
      : body;
  }
  if (status < 500 && isMiddlewareHttpError(exception)) {
    return { statusCode: status, message: exception.message };
  }
  return { statusCode: status, message: 'Internal server error' };
}

// REST only: the chat gateway has its own filter that acks socket errors.
@Catch()
export class EnvelopeExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(EnvelopeExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    if (host.getType() !== 'http') {
      throw exception;
    }

    const status = statusOf(exception);
    if (status >= 500) {
      this.logger.error(
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    const http = host.switchToHttp();
    const body = isRawResponseRoute(http.getRequest<Request>())
      ? toLegacyBody(exception, status)
      : toFailureBody(exception, status);
    http.getResponse<Response>().status(status).json(body);
  }
}
