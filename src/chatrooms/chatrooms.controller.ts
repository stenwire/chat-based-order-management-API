import {
  Controller,
  Get,
  Post,
  HttpCode,
  Query,
  ValidationPipe,
  Body,
  Patch,
  Param,
  UseGuards,
  NotFoundException,
  HttpStatus,
  ForbiddenException,
} from '@nestjs/common';
import { ChatRoomsService } from './chatrooms.service';
import { OrdersService } from '../orders/orders.service';
import { ChatsGateway } from '../chats/chats.gateway';
import { ChatsService } from '../chats/chats.service';
import { HistoryQueryDto } from '../chats/dto/history-query.dto';
import { CloseChatDto } from '../chats/dto/close-chat.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '@prisma/client';
import { ApiOperation, ApiTags, ApiParam } from '@nestjs/swagger';
import { GetCurrentUser } from '../auth/decorators/get-current-user.decorator';
import { SuccessResponse } from '../common/http/response-envelope';
import { ChatRoomDetailsDto } from './dto/chatroom-details.dto';
import { MessagePageDto } from '../chats/dto/message.dto';
import {
  ApiAccessToken,
  ApiConflict,
  ApiForbidden,
  ApiNotFound,
  ApiValidationError,
} from '../docs/api-responses';

const ApiRoomId = () =>
  ApiParam({ name: 'id', description: 'Chat room ID', format: 'uuid' });
const NOT_YOURS = "Not the room's customer or an admin";

@ApiTags('chatrooms')
@Controller('chatrooms')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiAccessToken()
export class ChatRoomsController {
  constructor(
    private readonly chatRoomsService: ChatRoomsService,
    private readonly orderService: OrdersService,
    private readonly chatsGateway: ChatsGateway,
    private readonly chatsService: ChatsService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List all chat rooms (admin)',
    description:
      'Every room with its order, customer, assigned admin and messages. Messages here omit `user`.',
  })
  @SuccessResponse('Chat rooms retrieved', {
    type: ChatRoomDetailsDto,
    isArray: true,
  })
  @ApiForbidden('Not an admin')
  @Roles(UserRole.ADMIN)
  async findAll(@GetCurrentUser() user: { id: string; role: UserRole }) {
    return await this.chatRoomsService.findAll(user.id, user.role);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get a chat room',
    description:
      'The room with its order, customer, assigned admin and every message. For its customer and admins.',
  })
  @ApiRoomId()
  @SuccessResponse('Chat room retrieved', { type: ChatRoomDetailsDto })
  @ApiForbidden(NOT_YOURS)
  @ApiNotFound('Chat room')
  async findOne(
    @Param('id') id: string,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    const chatRoom = await this.chatRoomsService.findOne(id);
    if (!chatRoom) {
      throw new NotFoundException(`Chat room with ID ${id} not found`);
    }
    if (chatRoom.userId !== user.id && user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('You do not have access to this chat room');
    }
    return chatRoom;
  }

  @Patch(':id/status')
  @ApiOperation({
    summary: 'Close a chat (assigned admin)',
    description:
      'Closes the room with a summary and moves its order to `PROCESSING` in one transaction, then notifies and disconnects everyone in the chat and publishes `ChatClosed`. Same as the socket `closeChat` event.\n\n' +
      '`closingSummary` is trimmed, then must be 1 to 1,000 characters; the socket applies the same rule. Closing a closed room returns 200 and changes nothing, even with a different summary.',
  })
  @ApiRoomId()
  @SuccessResponse('Chat closed', {
    type: ChatRoomDetailsDto,
    description: 'The closed room',
  })
  @ApiValidationError(
    '`closingSummary` is missing, empty after trimming, or longer than 1,000 characters',
    {
      'Empty or whitespace-only summary': ['closingSummary cannot be empty'],
      'Summary over 1,000 characters': [
        'closingSummary must be shorter than or equal to 1000 characters',
      ],
    },
  )
  @ApiForbidden('Not the admin assigned to this room')
  @ApiNotFound('Chat room')
  @ApiConflict('The order is no longer in `REVIEW`')
  @Roles(UserRole.ADMIN)
  async closeChatRoom(
    @Param('id') id: string,
    // Same rules as the socket's closeChat; transform applies the trim.
    @Body(new ValidationPipe({ whitelist: true, transform: true }))
    { closingSummary }: CloseChatDto,
    @GetCurrentUser('id') adminId: string,
  ) {
    await this.chatsGateway.closeChat({ id }, adminId, closingSummary);

    return this.chatRoomsService.findOne(id);
  }

  @Post(':id/claim')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'Claim an unassigned chat room (admin)',
    description:
      'Assigns a room that has no admin (its order was placed while no admin existed) to the caller. Claiming a room you already hold changes nothing.',
  })
  @ApiRoomId()
  @SuccessResponse('Chat room claimed', {
    type: ChatRoomDetailsDto,
    description: 'Claimed, or already yours',
  })
  @ApiForbidden('Not an admin')
  @ApiNotFound('Chat room')
  @ApiConflict('Assigned to another admin, or closed')
  async claim(@Param('id') id: string, @GetCurrentUser('id') adminId: string) {
    return this.chatRoomsService.claim(id, adminId);
  }

  @Get(':id/messages')
  @ApiOperation({
    summary: "Page through a room's messages",
    description:
      "Returns the newest page first, with messages oldest first within the page. For older pages, pass the previous `nextBefore` as `before` until `hasMore` is false. For the room's customer and admins.",
  })
  @ApiRoomId()
  @SuccessResponse('Messages retrieved', { type: MessagePageDto })
  @ApiValidationError(
    '`limit` outside 1-50, or `before` is not a message in this room',
  )
  @ApiForbidden(NOT_YOURS)
  @ApiNotFound('Chat room')
  async messages(
    @Param('id') id: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: HistoryQueryDto,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    return this.chatsService.getHistoryPageFor(user, id, query);
  }

  @Get('order/:orderId')
  @ApiOperation({
    summary: "Get an order's chat room",
    description:
      "Looks the room up by its order ID. For the order's customer and admins.",
  })
  @ApiParam({ name: 'orderId', description: 'Order ID', format: 'uuid' })
  @SuccessResponse('Chat room retrieved', { type: ChatRoomDetailsDto })
  @ApiForbidden("Not the order's customer or an admin")
  @ApiNotFound('Order or chat room')
  async findByOrderId(
    @Param('orderId') orderId: string,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    const isHaveAccess = await this.orderService.findOne(
      orderId,
      user.id,
      user.role,
    );

    if (!isHaveAccess) {
      throw new ForbiddenException('You do not have access to this order');
    }

    const chatRoom = await this.chatRoomsService.findByOrderId(orderId);
    if (!chatRoom) {
      throw new NotFoundException(`Chat room for order ${orderId} not found`);
    }
    return chatRoom;
  }
}
