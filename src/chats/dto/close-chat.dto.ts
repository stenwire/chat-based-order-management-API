import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { trim } from './send-message.dto';

export const MAX_CLOSING_SUMMARY_LENGTH = 1000;

export class CloseChatDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'closingSummary cannot be empty' })
  @MaxLength(MAX_CLOSING_SUMMARY_LENGTH)
  closingSummary: string;
}
