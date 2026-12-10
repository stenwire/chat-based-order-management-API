import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { RabbitMqBroker } from './rabbitmq';

interface OutboxRow {
  id: string;
  aggregateId: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: Date;
  attempts: number;
}

export interface DrainResult {
  published: number;
  failed: number;
}

export const MAX_RETRY_DELAY_MS = 60_000;

export function retryDelayMs(attempts: number): number {
  return Math.min(1000 * 2 ** Math.max(attempts - 1, 0), MAX_RETRY_DELAY_MS);
}

@Injectable()
export class OutboxPublisher
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(OutboxPublisher.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private timer?: NodeJS.Timeout;
  private inFlight?: Promise<unknown>;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly broker: RabbitMqBroker,
    config: ConfigService,
  ) {
    this.enabled = config.get('OUTBOX_PUBLISHER_ENABLED') !== 'false';
    this.intervalMs = Number(config.get('OUTBOX_POLL_INTERVAL_MS') ?? 1000);
  }

  onApplicationBootstrap() {
    if (this.enabled) {
      this.schedule();
    }
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.inFlight;
  }

  private schedule() {
    this.timer = setTimeout(async () => {
      this.inFlight = this.drainUntilIdle();
      await this.inFlight;
      if (!this.stopped) {
        this.schedule();
      }
    }, this.intervalMs);
  }

  private async drainUntilIdle() {
    try {
      let result: DrainResult;
      do {
        result = await this.drainOnce();
      } while (result.published > 0 && result.failed === 0 && !this.stopped);
    } catch (error) {
      this.logger.error(`Outbox drain failed: ${error.message}`);
    }
  }

  // SKIP LOCKED lets several instances drain concurrently without sending a
  // row twice. NOT EXISTS keeps one unpublished event per aggregate in
  // flight, so a failed event holds back later events for the same order
  // but not other orders.
  async drainOnce(batchSize = 50): Promise<DrainResult> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<OutboxRow[]>`
          SELECT "id", "aggregateId", "type", "payload", "createdAt", "attempts"
          FROM "OutboxEvent" e
          WHERE e."publishedAt" IS NULL
            AND e."nextAttemptAt" <= (NOW() AT TIME ZONE 'UTC')
            AND NOT EXISTS (
              SELECT 1 FROM "OutboxEvent" earlier
              WHERE earlier."aggregateId" = e."aggregateId"
                AND earlier."publishedAt" IS NULL
                AND earlier."sequence" < e."sequence"
            )
          ORDER BY e."sequence"
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED`;

        const result: DrainResult = { published: 0, failed: 0 };

        for (const row of rows) {
          try {
            await this.broker.publish({
              id: row.id,
              type: row.type,
              aggregateId: row.aggregateId,
              occurredAt: row.createdAt.toISOString(),
              payload: row.payload,
            });
          } catch (error) {
            const attempts = row.attempts + 1;
            await tx.outboxEvent.update({
              where: { id: row.id },
              data: {
                attempts,
                nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts)),
                lastError: String(error?.message ?? error).slice(0, 500),
              },
            });
            this.logger.warn(
              `Publishing ${row.type} ${row.id} failed (attempt ${attempts}): ${error?.message}`,
            );
            result.failed++;
            // The broker is likely down; leave the rest of the batch for later.
            break;
          }

          await tx.outboxEvent.update({
            where: { id: row.id },
            data: {
              publishedAt: new Date(),
              attempts: row.attempts + 1,
              lastError: null,
            },
          });
          result.published++;
        }

        return result;
      },
      { maxWait: 5_000, timeout: 30_000 },
    );
  }
}
