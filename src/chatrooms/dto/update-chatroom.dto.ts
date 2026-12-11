import { IsNotEmpty, IsString, IsEnum, IsOptional } from 'class-validator';
import { ChatRoomStatus } from '@prisma/client';
import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';

export class UpdateChatRoomDto {
  // Accepted but ignored: closing always sets CLOSED.
  @ApiHideProperty()
  @IsOptional()
  @IsEnum(ChatRoomStatus)
  status?: ChatRoomStatus;

  @ApiProperty({
    description: 'Required. Shown to both sides when the chat closes.',
    example: 'Agreed on two oak desks, delivery next week',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  closingSummary?: string;
}
