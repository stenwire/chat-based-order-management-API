import {
  Injectable,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ChatRoom, ChatRoomStatus, OrderStatus } from '@prisma/client';
import { applyTransition, findTransition } from '../orders/order-state';
import { recordEvent } from '../events/domain-events';

const CHAT_CLOSED_TRANSITION = findTransition(
  OrderStatus.PROCESSING,
  'CHAT_CLOSED',
)!;

export type ChatRoomRef = { orderId: string } | { id: string };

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

  async saveMessage(userId: string, orderId: string, content: string) {
    const chatRoom = await this.getChatRoom({ orderId });

    if (chatRoom.status === ChatRoomStatus.CLOSED) {
      throw new ForbiddenException('Chat room is closed');
    }

    return this.prisma.message.create({
      data: {
        content,
        userId,
        chatRoomId: chatRoom.id,
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });
  }

  async getChatHistory(orderId: string) {
    const chatRoom = await this.getChatRoom({ orderId });

    return this.prisma.message.findMany({
      where: { chatRoomId: chatRoom.id },
      include: {
        user: {
          select: {
            id: true,
            name: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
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
