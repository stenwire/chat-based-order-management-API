import { Test, TestingModule } from '@nestjs/testing';
import { ChatsService } from './chats.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  ConflictException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { ChatRoomStatus, OrderStatus } from '@prisma/client';

const mockPrismaService: any = {
  chatRoom: {
    findUnique: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    updateMany: jest.fn(),
  },
  user: {
    findUnique: jest.fn(),
  },
  message: {
    create: jest.fn(),
    findMany: jest.fn(),
  },
  order: {
    updateMany: jest.fn(),
    findUnique: jest.fn(),
    findUniqueOrThrow: jest.fn(),
  },
  outboxEvent: {
    create: jest.fn(),
  },
  orderStatusHistory: {
    create: jest.fn(),
  },
  $transaction: jest.fn((callback) => callback(mockPrismaService)),
};

describe('ChatsService', () => {
  let service: ChatsService;
  let prisma: typeof mockPrismaService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrismaService.$transaction.mockImplementation((callback) =>
      callback(mockPrismaService),
    );
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ChatsService,
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<ChatsService>(ChatsService);
    prisma = module.get(PrismaService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getChatRoom', () => {
    it('looks the room up by its order', async () => {
      const orderId = 'test-order';
      const dbChatRoom = { id: 'room-id', orderId };
      prisma.chatRoom.findUnique.mockResolvedValueOnce(dbChatRoom);

      const result = await service['getChatRoom']({ orderId });
      expect(result).toBe(dbChatRoom);
      expect(prisma.chatRoom.findUnique).toHaveBeenCalledWith({
        where: { orderId },
      });
    });

    it('should throw NotFoundException if chat room is not found', async () => {
      const orderId = 'test-order';
      prisma.chatRoom.findUnique.mockResolvedValueOnce(null);

      await expect(service['getChatRoom']({ orderId })).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('assertCanJoin', () => {
    const openRoom = {
      id: 'room-id',
      userId: 'owner-id',
      adminId: 'admin-id',
      status: 'OPEN',
    };

    it('allows the order owner', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce(openRoom);

      await expect(
        service.assertCanJoin('test-order', 'owner-id'),
      ).resolves.toBeUndefined();
    });

    it('allows the assigned admin', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce(openRoom);

      await expect(
        service.assertCanJoin('test-order', 'admin-id'),
      ).resolves.toBeUndefined();
    });

    it('rejects anyone else, including other admins', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce(openRoom);

      await expect(
        service.assertCanJoin('test-order', 'other-admin-id'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('rejects everyone once the room is closed', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce({
        ...openRoom,
        status: 'CLOSED',
      });

      await expect(
        service.assertCanJoin('test-order', 'owner-id'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('saveMessage', () => {
    it('should create a message in the chat room', async () => {
      const orderId = 'test-order';
      const userId = 'user-id';
      const content = 'Hello World';
      const chatRoom = { id: 'room-id', orderId };
      const createdMessage = { id: 'message-id', content };
      prisma.chatRoom.findUnique.mockResolvedValueOnce(chatRoom);
      prisma.message.create.mockResolvedValueOnce(createdMessage);

      const result = await service.saveMessage(userId, orderId, content);
      expect(result).toBe(createdMessage);
    });
  });

  describe('saveMessage on a closed room', () => {
    it('refuses to store the message', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce({
        id: 'room-id',
        status: ChatRoomStatus.CLOSED,
      });

      await expect(
        service.saveMessage('user-id', 'test-order', 'late'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.message.create).not.toHaveBeenCalled();
    });
  });

  describe('closeChat', () => {
    const openRoom = {
      id: 'room-id',
      orderId: 'order-id',
      userId: 'owner-id',
      adminId: 'admin-id',
      status: ChatRoomStatus.OPEN,
      closingSummary: null,
    };
    const closedRoom = {
      ...openRoom,
      status: ChatRoomStatus.CLOSED,
      closingSummary: 'done',
    };

    it('lets the assigned admin close the room and moves the order', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce(openRoom);
      prisma.chatRoom.updateMany.mockResolvedValueOnce({ count: 1 });
      prisma.order.updateMany.mockResolvedValueOnce({ count: 1 });
      prisma.chatRoom.findUniqueOrThrow.mockResolvedValueOnce(closedRoom);

      const result = await service.closeChat(
        { orderId: 'order-id' },
        'admin-id',
        'done',
      );

      expect(result).toEqual({ chatRoom: closedRoom, changed: true });
      expect(prisma.chatRoom.updateMany).toHaveBeenCalledWith({
        where: { id: 'room-id', status: ChatRoomStatus.OPEN },
        data: { status: ChatRoomStatus.CLOSED, closingSummary: 'done' },
      });
      expect(prisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-id', status: OrderStatus.REVIEW },
        data: { status: OrderStatus.PROCESSING },
      });
      expect(prisma.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-id',
          from: OrderStatus.REVIEW,
          to: OrderStatus.PROCESSING,
          actorId: 'admin-id',
        },
      });
      expect(prisma.outboxEvent.create).toHaveBeenCalledWith({
        data: {
          aggregateId: 'order-id',
          type: 'ChatClosed',
          payload: {
            orderId: 'order-id',
            chatRoomId: 'room-id',
            adminId: 'admin-id',
            closingSummary: 'done',
          },
        },
      });
    });

    it('rejects an admin who is not assigned to the room', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce(openRoom);

      await expect(
        service.closeChat({ orderId: 'order-id' }, 'other-admin', 'done'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects the customer', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce(openRoom);

      await expect(
        service.closeChat({ orderId: 'order-id' }, 'owner-id', 'done'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('treats a second close as a no-op success', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce(closedRoom);

      const result = await service.closeChat(
        { orderId: 'order-id' },
        'admin-id',
        'again',
      );

      expect(result).toEqual({ chatRoom: closedRoom, changed: false });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.outboxEvent.create).not.toHaveBeenCalled();
    });

    it('treats losing a concurrent close as a no-op success', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce(openRoom);
      prisma.chatRoom.updateMany.mockResolvedValueOnce({ count: 0 });
      prisma.chatRoom.findUniqueOrThrow.mockResolvedValueOnce(closedRoom);

      const result = await service.closeChat(
        { id: 'room-id' },
        'admin-id',
        'done',
      );

      expect(result).toEqual({ chatRoom: closedRoom, changed: false });
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
    });

    it('fails with 409 and rolls back if the order left REVIEW', async () => {
      prisma.chatRoom.findUnique.mockResolvedValueOnce(openRoom);
      prisma.chatRoom.updateMany.mockResolvedValueOnce({ count: 1 });
      prisma.order.updateMany.mockResolvedValueOnce({ count: 0 });
      prisma.order.findUnique.mockResolvedValueOnce({
        id: 'order-id',
        status: OrderStatus.COMPLETED,
      });

      await expect(
        service.closeChat({ orderId: 'order-id' }, 'admin-id', 'done'),
      ).rejects.toThrow(ConflictException);
    });
  });
});
