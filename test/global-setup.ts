import { execSync } from 'child_process';
import { defaultRabbitMqUrl, TEST_VHOST, testDatabaseUrl } from './test-env';

async function ensureVhost(amqpUrl: string) {
  const { hostname, username, password } = new URL(amqpUrl);
  const api =
    process.env.RABBITMQ_MANAGEMENT_URL ?? `http://${hostname}:15672/api`;
  const user = decodeURIComponent(username || 'guest');
  const headers = {
    Authorization: `Basic ${Buffer.from(
      `${user}:${decodeURIComponent(password || 'guest')}`,
    ).toString('base64')}`,
    'Content-Type': 'application/json',
  };

  for (const [path, body] of [
    [`/vhosts/${TEST_VHOST}`, {}],
    [
      `/permissions/${TEST_VHOST}/${encodeURIComponent(user)}`,
      { configure: '.*', write: '.*', read: '.*' },
    ],
  ] as const) {
    const response = await fetch(`${api}${path}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`RabbitMQ management ${path}: ${response.status}`);
    }
  }
}

export default async function globalSetup() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be set to run e2e tests');
  }

  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: testDatabaseUrl(databaseUrl) },
    stdio: 'ignore',
  });
  await ensureVhost(defaultRabbitMqUrl());
}
