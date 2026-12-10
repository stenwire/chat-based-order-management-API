import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditConsumer } from './audit.consumer';
import { OutboxPublisher } from './outbox.publisher';
import { RabbitMqBroker } from './rabbitmq';

@Module({
  imports: [PrismaModule],
  providers: [RabbitMqBroker, OutboxPublisher, AuditConsumer],
  exports: [RabbitMqBroker, OutboxPublisher, AuditConsumer],
})
export class EventsModule {}
