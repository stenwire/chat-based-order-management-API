import { Test, TestingModule } from '@nestjs/testing';
import { ChatsService } from './chats.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotFoundException, ForbiddenException } from '@nestjs/common';

const mockPrismaService = {
  chatRoom: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  user: {
    findUnique: jest.fn(),
  },
  message: {
    create: jest.fn(),
    findMany: jest.fn(),
  },
  $transaction: jest.fn(),
  order: {
    update: jest.fn(),
  },
};

describe('ChatsService', () => {
  let service: ChatsService;
  let prisma: typeof mockPrismaService;

  beforeEach(async () => {
    jest.clearAllMocks();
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

      const result = await service['getChatRoom'](orderId);
      expect(result).toBe(dbChatRoom);
      expect(prisma.chatRoom.findUnique).toHaveBeenCalledWith({
        where: { orderId },
      });
    });

    it('should throw NotFoundException if chat room is not found', async () => {
      const orderId = 'test-order';
      prisma.chatRoom.findUnique.mockResolvedValueOnce(null);

      await expect(service['getChatRoom'](orderId)).rejects.toThrow(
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
});
