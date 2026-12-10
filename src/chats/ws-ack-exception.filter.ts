import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { Socket } from 'socket.io';

function errorMessage(exception: unknown): string {
  const body =
    exception instanceof WsException
      ? exception.getError()
      : exception instanceof HttpException
        ? exception.getResponse()
        : undefined;

  if (typeof body === 'string') {
    return body;
  }

  const message = (body as { message?: string | string[] })?.message;
  if (message) {
    return Array.isArray(message) ? message.join('; ') : message;
  }

  return 'Internal server error';
}

// Without this, a failing pipe or handler never calls the client's ack and
// the client waits forever. Unexpected errors are logged, not leaked.
@Catch()
export class WsAckExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(WsAckExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const error = errorMessage(exception);
    if (error === 'Internal server error') {
      this.logger.error(exception);
    }

    const ack = host.getArgByIndex(2);
    if (typeof ack === 'function') {
      ack({ success: false, error });
      return;
    }

    host.switchToWs().getClient<Socket>().emit('exception', { error });
  }
}
