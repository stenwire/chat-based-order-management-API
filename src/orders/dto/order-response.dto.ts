import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus } from '@prisma/client';
import { UserSummaryDto } from '../../auth/dto/auth.dto';
import { ChatRoomResponseDto } from '../../chatrooms/dto/chatrooms-response.dto';

export class OrderResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Standing desk' })
  description: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { width: 160, colour: 'oak' },
  })
  specifications: Record<string, unknown>;

  @ApiProperty({ minimum: 1, example: 2 })
  quantity: number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: { source: 'web' },
  })
  metadata?: Record<string, unknown> | null;

  @ApiProperty({
    enum: OrderStatus,
    description:
      '`REVIEW` on creation, `PROCESSING` once the chat is closed, `COMPLETED` when an admin completes it',
  })
  status: OrderStatus;

  @ApiProperty({ format: 'uuid', description: 'The customer who placed it' })
  userId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class OrderDetailsDto extends OrderResponseDto {
  @ApiProperty({ type: ChatRoomResponseDto, nullable: true })
  chatRoom: ChatRoomResponseDto | null;

  @ApiProperty({ type: UserSummaryDto, description: 'The customer' })
  user: UserSummaryDto;
}
