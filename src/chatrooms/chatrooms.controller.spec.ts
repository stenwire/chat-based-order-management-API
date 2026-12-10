import { Test, TestingModule } from '@nestjs/testing';
import { ChatRoomsController } from './chatrooms.controller';
import { ChatRoomsService } from './chatrooms.service';
import { UpdateChatRoomDto } from './dto/update-chatroom.dto';
import { ChatRoomStatus } from '@prisma/client';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ChatsGateway } from '../chats/chats.gateway';
import { ChatsService } from '../chats/chats.service';
import { UserRole } from '@prisma/client';
import { OrdersModule } from '../orders/orders.module';

describe('ChatroomsController', () => {
  let controller: ChatRoomsController;

  const mockChatRoom = {
    id: '1',
    orderId: '1',
    adminId: '1',
    userId: '1',
    status: ChatRoomStatus.OPEN,
    closingSummary: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    order: {
      id: '1',
      description: 'Test Order',
    },
    admin: {
      id: '1',
      name: 'Admin',
      email: 'admin@test.com',
    },
    user: {
      id: '1',
      name: 'User',
      email: 'user@test.com',
    },
    messages: [],
  };

  const mockChatRoomsService = {
    create: jest.fn(),
    findAll: jest.fn(),
    findOne: jest.fn(),
    findByOrderId: jest.fn(),
    update: jest.fn(),
    claim: jest.fn(),
  };

  const mockChatsGateway = { closeChat: jest.fn() };
  const mockChatsService = { getHistoryPageFor: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ChatRoomsController],
      providers: [
        {
          provide: ChatRoomsService,
          useValue: mockChatRoomsService,
        },
        { provide: ChatsGateway, useValue: mockChatsGateway },
        { provide: ChatsService, useValue: mockChatsService },
      ],
      imports: [OrdersModule],
    }).compile();

    controller = module.get<ChatRoomsController>(ChatRoomsController);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('findAll', () => {
    it('should return an array of chat rooms', async () => {
      const mockChatRooms = [mockChatRoom];
      mockChatRoomsService.findAll.mockResolvedValueOnce(mockChatRooms);

      const result = await controller.findAll({
        id: '1',
        role: UserRole.ADMIN,
      });

      expect(result).toEqual(mockChatRooms);
      expect(mockChatRoomsService.findAll).toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('should return a chat room by id', async () => {
      mockChatRoomsService.findOne.mockResolvedValueOnce(mockChatRoom);

      const result = await controller.findOne('1', {
        id: mockChatRoom.userId,
        role: UserRole.USER,
      });

      expect(result).toEqual(mockChatRoom);
      expect(mockChatRoomsService.findOne).toHaveBeenCalledWith('1');
    });

    it('lets any admin read a room', async () => {
      mockChatRoomsService.findOne.mockResolvedValueOnce(mockChatRoom);

      await expect(
        controller.findOne('1', { id: 'other-admin', role: UserRole.ADMIN }),
      ).resolves.toEqual(mockChatRoom);
    });

    it("forbids a user who is not the room's customer", async () => {
      mockChatRoomsService.findOne.mockResolvedValueOnce(mockChatRoom);

      await expect(
        controller.findOne('1', { id: 'someone-else', role: UserRole.USER }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw NotFoundException when chat room not found', async () => {
      mockChatRoomsService.findOne.mockResolvedValueOnce(null);

      await expect(
        controller.findOne('999', { id: '1', role: UserRole.USER }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('closeChatRoom', () => {
    const updateDto: UpdateChatRoomDto = {
      status: ChatRoomStatus.CLOSED,
      closingSummary: 'Chat closed',
    };
    const closedRoom = {
      ...mockChatRoom,
      status: ChatRoomStatus.CLOSED,
      closingSummary: 'Chat closed',
    };

    it('closes through the shared close flow as the current admin', async () => {
      mockChatsGateway.closeChat.mockResolvedValueOnce({
        chatRoom: closedRoom,
        changed: true,
      });
      mockChatRoomsService.findOne.mockResolvedValueOnce(closedRoom);

      const result = await controller.closeChatRoom('1', updateDto, 'admin-1');

      expect(mockChatsGateway.closeChat).toHaveBeenCalledWith(
        { id: '1' },
        'admin-1',
        'Chat closed',
      );
      expect(result.status).toBe(ChatRoomStatus.CLOSED);
      expect(result.closingSummary).toBe('Chat closed');
    });

    it('should throw BadRequestException when closing summary is missing', async () => {
      await expect(
        controller.closeChatRoom(
          '1',
          { status: ChatRoomStatus.CLOSED },
          'admin-1',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockChatsGateway.closeChat).not.toHaveBeenCalled();
    });

    it('propagates NotFoundException when chat room not found', async () => {
      mockChatsGateway.closeChat.mockRejectedValueOnce(
        new NotFoundException('Chat room not found'),
      );

      await expect(
        controller.closeChatRoom('999', updateDto, 'admin-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('propagates ForbiddenException for an unassigned admin', async () => {
      mockChatsGateway.closeChat.mockRejectedValueOnce(
        new ForbiddenException('Only the assigned admin can close this chat'),
      );

      await expect(
        controller.closeChatRoom('1', updateDto, 'admin-2'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('returns the room unchanged when it is already closed', async () => {
      mockChatsGateway.closeChat.mockResolvedValueOnce({
        chatRoom: closedRoom,
        changed: false,
      });
      mockChatRoomsService.findOne.mockResolvedValueOnce(closedRoom);

      const result = await controller.closeChatRoom('1', updateDto, 'admin-1');

      expect(result).toEqual(closedRoom);
    });
  });

  describe('claim', () => {
    it('claims the room for the current admin', async () => {
      const claimed = { ...mockChatRoom, adminId: 'admin-9' };
      mockChatRoomsService.claim.mockResolvedValueOnce(claimed);

      await expect(controller.claim('1', 'admin-9')).resolves.toEqual(claimed);
      expect(mockChatRoomsService.claim).toHaveBeenCalledWith('1', 'admin-9');
    });
  });

  describe('messages', () => {
    it('pages messages for the current user', async () => {
      const page = { messages: [], hasMore: false, nextBefore: null };
      const user = { id: 'u1', role: UserRole.USER };
      mockChatsService.getHistoryPageFor.mockResolvedValueOnce(page);

      await expect(
        controller.messages('room-1', { limit: 10 }, user),
      ).resolves.toBe(page);
      expect(mockChatsService.getHistoryPageFor).toHaveBeenCalledWith(
        user,
        'room-1',
        { limit: 10 },
      );
    });
  });

  // describe('findByOrderId', () => {
  //   it('should return a chat room by order id', async () => {
  //     mockChatRoomsService.findByOrderId.mockResolvedValueOnce(mockChatRoom);

  //     const result = await controller.findByOrderId('1', {
  //       id: '1',
  //       role: 'ADMIN',
  //     });

  //     expect(result).toEqual(mockChatRoom);
  //     expect(mockChatRoomsService.findByOrderId).toHaveBeenCalledWith('1');
  //   });

  //   it('should throw NotFoundException when chat room not found', async () => {
  //     mockChatRoomsService.findByOrderId.mockResolvedValueOnce(null);

  //     await expect(
  //       controller.findByOrderId('999', { id: '1', role: 'ADMIN' }),
  //     ).rejects.toThrow(NotFoundException);
  //   });
  // });
});
