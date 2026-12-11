import { ApiProperty } from '@nestjs/swagger';
import { UserSummaryDto } from '../../auth/dto/auth.dto';
import { MessageDto } from '../../chats/dto/message.dto';
import { OrderResponseDto } from '../../orders/dto/order-response.dto';
import { ChatRoomResponseDto } from './chatrooms-response.dto';

export class ChatRoomDetailsDto extends ChatRoomResponseDto {
  @ApiProperty({ type: OrderResponseDto })
  order: OrderResponseDto;

  @ApiProperty({
    type: [MessageDto],
    description:
      'Every message, oldest first. Use `GET /chatrooms/{id}/messages` to page through long chats.',
  })
  messages: MessageDto[];

  @ApiProperty({ type: UserSummaryDto, nullable: true })
  admin: UserSummaryDto | null;

  @ApiProperty({ type: UserSummaryDto })
  user: UserSummaryDto;
}
