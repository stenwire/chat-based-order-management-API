import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, Observable } from 'rxjs';
import {
  DEFAULT_SUCCESS_MESSAGE,
  isRawResponseRoute,
  RESPONSE_MESSAGE,
  SuccessBody,
} from './response-envelope';

// REST only: socket acks keep their own format.
@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (
      context.getType() !== 'http' ||
      isRawResponseRoute(context.switchToHttp().getRequest())
    ) {
      return next.handle();
    }

    const message =
      this.reflector.getAllAndOverride<string>(RESPONSE_MESSAGE, [
        context.getHandler(),
        context.getClass(),
      ]) ?? DEFAULT_SUCCESS_MESSAGE;

    return next.handle().pipe(
      map(
        (data): SuccessBody => ({
          status: 'success',
          message,
          data: data ?? null,
        }),
      ),
    );
  }
}
