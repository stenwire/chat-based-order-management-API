import {
  BadRequestException,
  ConflictException,
  Injectable,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  ChatRoom,
  ChatRoomStatus,
  OrderStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { HISTORY_PAGE_SIZE, HistoryQueryDto } from './dto/history-query.dto';
import { applyTransition, findTransition } from '../orders/order-state';
import { recordEvent } from '../events/domain-events';

const CHAT_CLOSED_TRANSITION = findTransition(
  OrderStatus.PROCESSING,
  'CHAT_CLOSED',
)!;

export type ChatRoomRef = { orderId: string } | { id: string };

const MESSAGE_INCLUDE = {
  user: { select: { id: true, name: true } },
} satisfies Prisma.MessageInclude;

export type ChatMessage = Prisma.MessageGetPayload<{
  include: typeof MESSAGE_INCLUDE;
}>;

export interface SaveMessageResult {
  message: ChatMessage;
  // false when this clientMessageId was already stored: a resend.
  created: boolean;
}

export interface MessagePage {
  messages: ChatMessage[];
  hasMore: boolean;
  // Pass as `before` to load the next older page.
  nextBefore: string | null;
}

export interface CloseChatResult {
  chatRoom: ChatRoom;
  // false when the room was already closed and nothing was written.
  changed: boolean;
}

@Injectable()
export class ChatsService {
  constructor(private readonly prisma: PrismaService) {}

  private async getChatRoom(ref: ChatRoomRef) {
    const chatRoom = await this.prisma.chatRoom.findUnique({ where: ref });

    if (!chatRoom) {
      throw new NotFoundException('Chat room not found');
    }

    return chatRoom;
  }

  // Only the order's owner and the room's assigned admin may join.
  async assertCanJoin(orderId: string, userId: string): Promise<void> {
    const chatRoom = await this.getChatRoom({ orderId });

    if (chatRoom.status === ChatRoomStatus.CLOSED) {
      throw new ForbiddenException('Chat room is closed');
    }

    if (chatRoom.userId !== userId && chatRoom.adminId !== userId) {
      throw new ForbiddenException('Access denied');
    }
  }

  // Insert first and let the unique (chatRoomId, clientMessageId) index
  // catch resends, so two racing sends of one message cannot both store it.
  async saveMessage(
    userId: string,
    orderId: string,
    content: string,
    clientMessageId: string,
  ): Promise<SaveMessageResult> {
    const chatRoom = await this.getChatRoom({ orderId });

    if (chatRoom.status === ChatRoomStatus.CLOSED) {
      throw new ForbiddenException('Chat room is closed');
    }

    try {
      const message = await this.prisma.message.create({
        data: { content, userId, chatRoomId: chatRoom.id, clientMessageId },
        include: MESSAGE_INCLUDE,
      });
      return { message, created: true };
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      ) {
        throw error;
      }
    }

    const existing = await this.prisma.message.findUnique({
      where: {
        chatRoomId_clientMessageId: {
          chatRoomId: chatRoom.id,
          clientMessageId,
        },
      },
      include: MESSAGE_INCLUDE,
    });

    if (!existing || existing.userId !== userId) {
      throw new ConflictException(
        'clientMessageId is already used by another message in this chat',
      );
    }

    return { message: existing, created: false };
  }

  // Keyset pagination on (createdAt, id), newest first, returned oldest
  // first. Stable while new messages arrive, unlike OFFSET.
  async getHistoryPage(
    ref: ChatRoomRef,
    { before, limit = HISTORY_PAGE_SIZE }: HistoryQueryDto = {},
  ): Promise<MessagePage> {
    const chatRoom = await this.getChatRoom(ref);
    const where: Prisma.MessageWhereInput = { chatRoomId: chatRoom.id };

    if (before) {
      const cursor = await this.prisma.message.findFirst({
        where: { id: before, chatRoomId: chatRoom.id },
        select: { id: true, createdAt: true },
      });
      if (!cursor) {
        throw new BadRequestException('`before` is not a message in this chat');
      }
      where.OR = [
        { createdAt: { lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { lt: cursor.id } },
      ];
    }

    const rows = await this.prisma.message.findMany({
      where,
      include: MESSAGE_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const messages = rows.slice(0, limit).reverse();
    return {
      messages,
      hasMore,
      nextBefore: hasMore ? messages[0].id : null,
    };
  }

  // REST access matches the rest of the chatrooms API: the order's owner or
  // any admin. The socket is stricter and admits only the assigned admin.
  async getHistoryPageFor(
    viewer: { id: string; role: UserRole },
    chatRoomId: string,
    query: HistoryQueryDto,
  ): Promise<MessagePage> {
    const chatRoom = await this.getChatRoom({ id: chatRoomId });

    if (chatRoom.userId !== viewer.id && viewer.role !== UserRole.ADMIN) {
      throw new ForbiddenException('Access denied');
    }

    return this.getHistoryPage({ id: chatRoomId }, query);
  }

  async closeChat(
    ref: ChatRoomRef,
    adminId: string,
    closingSummary: string,
  ): Promise<CloseChatResult> {
    const chatRoom = await this.getChatRoom(ref);

    if (chatRoom.adminId !== adminId) {
      throw new ForbiddenException(
        'Only the assigned admin can close this chat',
      );
    }

    if (chatRoom.status === ChatRoomStatus.CLOSED) {
      return { chatRoom, changed: false };
    }

    return this.prisma.$transaction(async (tx) => {
      const closed = await tx.chatRoom.updateMany({
        where: { id: chatRoom.id, status: ChatRoomStatus.OPEN },
        data: { status: ChatRoomStatus.CLOSED, closingSummary },
      });

      const current = () =>
        tx.chatRoom.findUniqueOrThrow({ where: { id: chatRoom.id } });

      // A concurrent close won the race: same outcome as closing twice.
      if (closed.count === 0) {
        return { chatRoom: await current(), changed: false };
      }

      await applyTransition(
        tx,
        chatRoom.orderId,
        CHAT_CLOSED_TRANSITION,
        adminId,
      );
      await recordEvent(tx, {
        type: 'ChatClosed',
        aggregateId: chatRoom.orderId,
        payload: {
          orderId: chatRoom.orderId,
          chatRoomId: chatRoom.id,
          adminId,
          closingSummary,
        },
      });

      return { chatRoom: await current(), changed: true };
    });
  }
}
