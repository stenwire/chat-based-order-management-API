import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export const MAX_MESSAGE_LENGTH = 2000;

export const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class SendMessageDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'content cannot be empty' })
  @MaxLength(MAX_MESSAGE_LENGTH)
  content: string;
}
