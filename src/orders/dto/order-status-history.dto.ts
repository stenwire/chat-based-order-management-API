import { ApiProperty } from '@nestjs/swagger';
import { OrderStatus } from '@prisma/client';

export class OrderStatusHistoryDto {
  @ApiProperty({
    enum: OrderStatus,
    nullable: true,
    description: 'Null for the creation entry',
  })
  from: OrderStatus | null;

  @ApiProperty({ enum: OrderStatus })
  to: OrderStatus;

  @ApiProperty({
    nullable: true,
    description: 'Who made the change; null if that user was deleted',
  })
  actorId: string | null;

  @ApiProperty()
  at: Date;
}
