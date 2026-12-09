// e2e runs inside the dev container next to the dev server, so it gets its
// own database and RabbitMQ vhost: it never wipes dev data and never races
// the dev server's outbox publisher or consumer for messages.
export const TEST_VHOST = 'orders_test';

export function testDatabaseUrl(url: string): string {
  const parsed = new URL(url);
  const database = parsed.pathname.replace(/^\//, '');
  if (!database.endsWith('_test')) {
    parsed.pathname = `/${database}_test`;
  }
  return parsed.toString();
}

export function testRabbitMqUrl(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${TEST_VHOST}`;
  return parsed.toString();
}

export const defaultRabbitMqUrl = () =>
  process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672';
