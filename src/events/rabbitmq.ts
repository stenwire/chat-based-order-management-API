import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as amqp from 'amqplib';
import { EventEnvelope, ROUTING_KEYS, DomainEventType } from './domain-events';

export const EXCHANGE = 'orders';
export const DEAD_LETTER_EXCHANGE = 'orders.dlx';
export const AUDIT_QUEUE = 'orders.audit';
export const AUDIT_DEAD_LETTER_QUEUE = 'orders.audit.dlq';
export const AUDIT_DELIVERY_LIMIT = 5;

type Connection = Awaited<ReturnType<typeof amqp.connect>>;

// amqplib close() can wait forever if the peer is already gone.
export async function closeQuietly(close: () => Promise<unknown>) {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    close().catch(() => undefined),
    new Promise((resolve) => (timer = setTimeout(resolve, 2000))),
  ]);
  clearTimeout(timer);
}

// Every channel asserts the full topology, so whichever side connects
// first (publisher or consumer) creates it. All declarations are idempotent.
async function assertTopology(channel: amqp.Channel) {
  await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
  await channel.assertExchange(DEAD_LETTER_EXCHANGE, 'fanout', {
    durable: true,
  });
  await channel.assertQueue(AUDIT_DEAD_LETTER_QUEUE, { durable: true });
  await channel.bindQueue(AUDIT_DEAD_LETTER_QUEUE, DEAD_LETTER_EXCHANGE, '');
  // A quorum queue counts redeliveries and dead-letters a message after
  // AUDIT_DELIVERY_LIMIT failed attempts.
  await channel.assertQueue(AUDIT_QUEUE, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-delivery-limit': AUDIT_DELIVERY_LIMIT,
      'x-dead-letter-exchange': DEAD_LETTER_EXCHANGE,
    },
  });
  await channel.bindQueue(AUDIT_QUEUE, EXCHANGE, '#');
}

@Injectable()
export class RabbitMqBroker implements OnApplicationShutdown {
  private readonly logger = new Logger(RabbitMqBroker.name);
  private readonly url: string;
  private connection?: Promise<Connection>;
  private publishChannel?: Promise<amqp.ConfirmChannel>;
  private closing = false;

  constructor(config: ConfigService) {
    this.url =
      config.get<string>('RABBITMQ_URL') ?? 'amqp://guest:guest@localhost:5672';
  }

  // Connects lazily and reconnects on the next call after a failure, so the
  // API keeps serving requests while the broker is down.
  private getConnection(): Promise<Connection> {
    this.connection ??= amqp
      .connect(this.url, { timeout: 5000 })
      .then((connection) => {
        const reset = () => {
          this.connection = undefined;
          this.publishChannel = undefined;
        };
        connection.on('error', (error) =>
          this.logger.warn(`RabbitMQ connection error: ${error.message}`),
        );
        connection.on('close', reset);
        return connection;
      })
      .catch((error) => {
        this.connection = undefined;
        throw error;
      });
    return this.connection;
  }

  async createChannel(): Promise<amqp.Channel> {
    const channel = await (await this.getConnection()).createChannel();
    await assertTopology(channel);
    return channel;
  }

  private getPublishChannel(): Promise<amqp.ConfirmChannel> {
    this.publishChannel ??= this.getConnection()
      .then(async (connection) => {
        const channel = await connection.createConfirmChannel();
        channel.on('close', () => (this.publishChannel = undefined));
        channel.on('error', () => (this.publishChannel = undefined));
        await assertTopology(channel);
        return channel;
      })
      .catch((error) => {
        this.publishChannel = undefined;
        throw error;
      });
    return this.publishChannel;
  }

  // Resolves only once the broker confirms the message is stored.
  async publish(envelope: EventEnvelope): Promise<void> {
    const channel = await this.getPublishChannel();
    const routingKey =
      ROUTING_KEYS[envelope.type as DomainEventType] ?? 'unknown';

    await new Promise<void>((resolve, reject) =>
      channel.publish(
        EXCHANGE,
        routingKey,
        Buffer.from(JSON.stringify(envelope)),
        {
          persistent: true,
          contentType: 'application/json',
          messageId: envelope.id,
          type: envelope.type,
          timestamp: Math.floor(Date.parse(envelope.occurredAt) / 1000),
        },
        (error) => (error ? reject(error) : resolve()),
      ),
    );
  }

  // Runs after every onModuleDestroy, so consumers have closed their
  // channels before the connection goes away.
  async onApplicationShutdown() {
    if (this.closing || !this.connection) {
      return;
    }
    this.closing = true;
    await closeQuietly(async () => (await this.connection)?.close());
  }
}
