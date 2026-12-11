import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { trim } from './send-message.dto';

export const MAX_CLOSING_SUMMARY_LENGTH = 1000;

export class CloseChatDto {
  @ApiProperty({
    minLength: 1,
    maxLength: MAX_CLOSING_SUMMARY_LENGTH,
    description: `Required. Leading and trailing spaces are removed first; what remains must be 1 to ${MAX_CLOSING_SUMMARY_LENGTH.toLocaleString('en-US')} characters. Stored on the room and sent to both sides in \`chatClosed\`. The same rule applies over REST and the socket.`,
    example: 'Agreed on two oak desks, delivery next week',
  })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'closingSummary cannot be empty' })
  @MaxLength(MAX_CLOSING_SUMMARY_LENGTH)
  closingSummary: string;
}
