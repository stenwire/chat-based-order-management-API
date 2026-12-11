import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MessageDto } from './message.dto';

// Socket payloads, listed in the OpenAPI document as schemas only.

export class SocketErrorDto {
  @ApiProperty({ example: 'Access denied' })
  message: string;
}

export class ChatClosedEventDto {
  @ApiProperty({ format: 'uuid' })
  orderId: string;

  @ApiProperty({ example: 'Agreed on two oak desks, delivery next week' })
  closingSummary: string;
}

export class SocketFailureAckDto {
  @ApiProperty({ enum: [false] })
  success: false;

  @ApiProperty({ example: 'content cannot be empty' })
  error: string;
}

export class SendMessageAckDto {
  @ApiProperty({ enum: [true] })
  success: true;

  @ApiProperty({ type: MessageDto })
  message: MessageDto;

  @ApiProperty({
    description:
      'True when this clientMessageId was already stored: the stored message is returned and not broadcast again',
  })
  duplicate: boolean;
}

export class ReauthenticateAckDto {
  @ApiProperty({ enum: [true] })
  success: true;

  @ApiPropertyOptional({
    nullable: true,
    description: 'When the new token expires',
  })
  expiresAt: Date | null;
}
