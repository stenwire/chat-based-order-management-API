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
  BadRequestException,
  HttpStatus,
  ForbiddenException,
} from '@nestjs/common';
import { ChatRoomsService } from './chatrooms.service';
import { OrdersService } from '../orders/orders.service';
import { ChatsGateway } from '../chats/chats.gateway';
import { ChatsService } from '../chats/chats.service';
import { HistoryQueryDto } from '../chats/dto/history-query.dto';
import { UpdateChatRoomDto } from './dto/update-chatroom.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '@prisma/client';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
  ApiResponse,
} from '@nestjs/swagger';
import { GetCurrentUser } from '../auth/decorators/get-current-user.decorator';
import { ChatRoomResponseDto } from './dto/chatrooms-response.dto'; // A DTO for response example

@ApiTags('chatrooms')
@Controller('chatrooms')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth()
export class ChatRoomsController {
  constructor(
    private readonly chatRoomsService: ChatRoomsService,
    private readonly orderService: OrdersService,
    private readonly chatsGateway: ChatsGateway,
    private readonly chatsService: ChatsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Fetch all rooms (ADMIN only)' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Successful response',
    type: [ChatRoomResponseDto],
  })
  @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'Forbidden' })
  @Roles(UserRole.ADMIN)
  async findAll(@GetCurrentUser() user: { id: string; role: UserRole }) {
    return await this.chatRoomsService.findAll(user.id, user.role);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Fetch one room (its customer or ADMIN)' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Successful response',
    type: ChatRoomResponseDto,
  })
  @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'No access' })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Chat room not found',
  })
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
    summary:
      'Close the chat room and move its order to PROCESSING (assigned ADMIN only)',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Closed, or already closed (no change)',
    type: ChatRoomResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'Not the assigned admin',
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Chat room not found',
  })
  @Roles(UserRole.ADMIN)
  async closeChatRoom(
    @Param('id') id: string,
    @Body() updateChatRoomDto: UpdateChatRoomDto,
    @GetCurrentUser('id') adminId: string,
  ) {
    if (!updateChatRoomDto.closingSummary) {
      throw new BadRequestException('Closing summary is required');
    }

    await this.chatsGateway.closeChat(
      { id },
      adminId,
      updateChatRoomDto.closingSummary,
    );

    return this.chatRoomsService.findOne(id);
  }

  @Post(':id/claim')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'Assign an unassigned chat room to yourself (ADMIN only)',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Claimed, or already yours',
    type: ChatRoomResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description: 'Assigned to another admin, or closed',
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Chat room not found',
  })
  async claim(@Param('id') id: string, @GetCurrentUser('id') adminId: string) {
    return this.chatRoomsService.claim(id, adminId);
  }

  @Get(':id/messages')
  @ApiOperation({
    summary:
      "Page through a room's messages, newest page first (owner or ADMIN)",
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      '`{ messages, hasMore, nextBefore }`; messages are oldest first',
  })
  @ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'No access' })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Chat room not found',
  })
  async messages(
    @Param('id') id: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: HistoryQueryDto,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    return this.chatsService.getHistoryPageFor(user, id, query);
  }

  @Get('order/:orderId')
  @ApiOperation({ summary: 'Fetch room order details' })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Successful response',
    type: ChatRoomResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Chat room not found',
  })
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
