import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { ResponseEnvelopeInterceptor } from './common/http/response-envelope.interceptor';
import { EnvelopeExceptionFilter } from './common/http/envelope-exception.filter';
import { RedisIoAdapter } from './chats/redis-io.adapter';

import { API_PREFIX } from './config/api-prefix';

export { API_PREFIX };

// Shared by main.ts and the e2e suites so tests run the production pipeline.
// Without REDIS_URL, Socket.IO keeps its in-memory, single-instance adapter.
export async function configureApp(
  app: INestApplication,
): Promise<INestApplication> {
  app.setGlobalPrefix(API_PREFIX);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
  app.useGlobalInterceptors(
    new ResponseEnvelopeInterceptor(app.get(Reflector)),
  );
  app.useGlobalFilters(new EnvelopeExceptionFilter());

  const config = app.get(ConfigService);
  const redisUrl = config.get<string>('REDIS_URL');
  if (redisUrl) {
    const adapter = new RedisIoAdapter(
      app,
      redisUrl,
      config.get<string>('SOCKET_IO_REDIS_KEY') ?? 'socket.io',
    );
    await adapter.connectToRedis();
    app.useWebSocketAdapter(adapter);
  }

  return app;
}
