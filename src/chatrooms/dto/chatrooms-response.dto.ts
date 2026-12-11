import { ApiProperty } from '@nestjs/swagger';
import { ChatRoomStatus } from '@prisma/client';

export class ChatRoomResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    enum: ChatRoomStatus,
    description: 'Becomes `CLOSED` when the assigned admin closes the chat',
  })
  status: ChatRoomStatus;

  @ApiProperty({
    nullable: true,
    example: 'Agreed on two oak desks, delivery next week',
    description: "The admin's summary, set when the chat is closed",
  })
  closingSummary: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({ format: 'uuid' })
  orderId: string;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description:
      'The assigned admin; null if no admin existed when the order was created, until one claims it',
  })
  adminId: string | null;

  @ApiProperty({ format: 'uuid', description: 'The customer' })
  userId: string;
}
