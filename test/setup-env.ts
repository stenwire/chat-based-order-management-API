import {
  defaultRabbitMqUrl,
  testDatabaseUrl,
  testRabbitMqUrl,
} from './test-env';

process.env.DATABASE_URL = testDatabaseUrl(process.env.DATABASE_URL ?? '');
process.env.RABBITMQ_URL = testRabbitMqUrl(defaultRabbitMqUrl());
// Tests drain the outbox explicitly so they can assert on each step.
process.env.OUTBOX_PUBLISHER_ENABLED = 'false';
// Keep test Socket.IO traffic off the dev server's Redis channels.
process.env.SOCKET_IO_REDIS_KEY = 'socket.io-test';
