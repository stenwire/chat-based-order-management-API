import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class MessageAuthorDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Ada Lovelace' })
  name: string;

  @ApiPropertyOptional({
    example: 'ada@example.com',
    description:
      'Only in `GET /chatrooms/{id}` and `GET /chatrooms/order/{orderId}`',
  })
  email?: string;
}

export class MessageDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Could the desk be 160 cm wide?' })
  content: string;

  @ApiProperty({
    nullable: true,
    example: '0f8fad5b-d9cb-469f-a165-70867728950e',
    description: 'The sender-generated ID that makes resending safe',
  })
  clientMessageId: string | null;

  @ApiProperty({ format: 'uuid', description: 'The sender' })
  userId: string;

  @ApiProperty({ format: 'uuid' })
  chatRoomId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiPropertyOptional({
    type: MessageAuthorDto,
    description: 'Included in history pages and socket events',
  })
  user?: MessageAuthorDto;
}

export class MessagePageDto {
  @ApiProperty({ type: [MessageDto], description: 'Oldest first' })
  messages: MessageDto[];

  @ApiProperty({ description: 'Whether older messages exist' })
  hasMore: boolean;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description: 'Pass as `before` to get the next older page; null when none',
  })
  nextBefore: string | null;
}
