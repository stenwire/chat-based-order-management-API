import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { Channel, ConsumeMessage } from 'amqplib';
import { PrismaService } from '../prisma/prisma.service';
import { EventEnvelope, parseEnvelope } from './domain-events';
import { AUDIT_QUEUE, closeQuietly, RabbitMqBroker } from './rabbitmq';

const RECONNECT_DELAY_MS = 5000;

@Injectable()
export class AuditConsumer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AuditConsumer.name);
  private readonly enabled: boolean;
  private channel?: Channel;
  private retryTimer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly broker: RabbitMqBroker,
    config: ConfigService,
  ) {
    this.enabled = config.get('AUDIT_CONSUMER_ENABLED') !== 'false';
  }

  onApplicationBootstrap() {
    if (this.enabled) {
      void this.start();
    }
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    const channel = this.channel;
    this.channel = undefined;
    if (channel) {
      await closeQuietly(() => channel.close());
    }
  }

  private async start() {
    try {
      const channel = await this.broker.createChannel();
      await channel.prefetch(10);
      channel.on('close', () => {
        if (this.channel === channel) {
          this.retryLater();
        }
      });
      channel.on('error', () => undefined);
      await channel.consume(AUDIT_QUEUE, (message) =>
        this.onMessage(channel, message),
      );
      this.channel = channel;
    } catch (error) {
      this.logger.warn(`Audit consumer not connected: ${error.message}`);
      this.retryLater();
    }
  }

  private retryLater() {
    this.channel = undefined;
    if (!this.stopped) {
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => this.start(), RECONNECT_DELAY_MS);
    }
  }

  async onMessage(channel: Channel, message: ConsumeMessage | null) {
    if (!message) {
      return;
    }

    let envelope: EventEnvelope;
    try {
      envelope = parseEnvelope(message.content);
    } catch (error) {
      // Retrying cannot fix a malformed message: dead-letter it now.
      this.logger.error(`Dead-lettering malformed message: ${error.message}`);
      channel.nack(message, false, false);
      return;
    }

    try {
      await this.handle(envelope);
      channel.ack(message);
    } catch (error) {
      // Requeue; the quorum queue dead-letters after its delivery limit.
      this.logger.warn(
        `Audit write for ${envelope.id} failed: ${error.message}`,
      );
      channel.nack(message, false, true);
    }
  }

  // Idempotent: a redelivered event ID hits ON CONFLICT DO NOTHING.
  async handle(envelope: EventEnvelope): Promise<void> {
    await this.prisma.auditLog.createMany({
      data: [
        {
          eventId: envelope.id,
          type: envelope.type,
          aggregateId: envelope.aggregateId,
          payload: envelope.payload as Prisma.InputJsonObject,
          occurredAt: new Date(envelope.occurredAt),
        },
      ],
      skipDuplicates: true,
    });
  }
}
