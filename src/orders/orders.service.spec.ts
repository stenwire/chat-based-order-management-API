// orders.service.spec.ts
import { Test, TestingModule } from '@nestjs/testing';
import { OrdersService } from './orders.service';
import { PrismaService } from '../prisma/prisma.service';
import { UserRole, OrderStatus, ChatRoomStatus } from '@prisma/client';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';

describe('OrdersService', () => {
  let service: OrdersService;
  // let prismaService: PrismaService;

  const mockPrismaService = {
    order: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    message: {
      deleteMany: jest.fn(),
    },
    outboxEvent: {
      create: jest.fn(),
    },
    orderStatusHistory: {
      create: jest.fn(),
      findMany: jest.fn(),
    },
    user: {
      findMany: jest.fn(),
    },
    chatRoom: {
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
    $transaction: jest.fn((callback) => callback(mockPrismaService)),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrdersService,
        {
          provide: PrismaService,
          useValue: mockPrismaService,
        },
      ],
    }).compile();

    service = module.get<OrdersService>(OrdersService);
    // prismaService = module.get<PrismaService>(PrismaService);

    // Clear all mocks before each test
    jest.clearAllMocks();
  });

  describe('create', () => {
    const createOrderDto = {
      description: 'Test order',
      specifications: { type: 'test' },
      quantity: 1,
      metadata: { note: 'test note' },
    };

    const userId = 'user-123';
    const adminId = 'admin-123';

    const expectedOrder = {
      id: 'order-123',
      ...createOrderDto,
      userId,
      status: OrderStatus.REVIEW,
    };

    it('assigns the chat room to the least-loaded admin', async () => {
      mockPrismaService.order.create.mockResolvedValueOnce(expectedOrder);
      mockPrismaService.user.findMany.mockResolvedValueOnce([
        { id: 'busy-admin', _count: { chatRooms: 4 } },
        { id: adminId, _count: { chatRooms: 1 } },
      ]);

      const result = await service.create(userId, createOrderDto);

      expect(result).toEqual(expectedOrder);
      expect(mockPrismaService.order.create).toHaveBeenCalledWith({
        data: { ...createOrderDto, userId, status: OrderStatus.REVIEW },
      });
      expect(mockPrismaService.chatRoom.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-123',
          adminId,
          userId,
          status: ChatRoomStatus.OPEN,
        },
      });
      expect(mockPrismaService.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-123',
          from: null,
          to: OrderStatus.REVIEW,
          actorId: userId,
        },
      });
      expect(mockPrismaService.outboxEvent.create).toHaveBeenCalledWith({
        data: {
          aggregateId: 'order-123',
          type: 'OrderCreated',
          payload: {
            orderId: 'order-123',
            userId,
            adminId,
            quantity: 1,
            description: 'Test order',
          },
        },
      });
    });

    it('still creates the order with an unassigned room when no admin exists', async () => {
      mockPrismaService.order.create.mockResolvedValueOnce(expectedOrder);
      mockPrismaService.user.findMany.mockResolvedValueOnce([]);

      const result = await service.create(userId, createOrderDto);

      expect(result).toEqual(expectedOrder);
      expect(mockPrismaService.chatRoom.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-123',
          adminId: null,
          userId,
          status: ChatRoomStatus.OPEN,
        },
      });
    });
  });

  describe('findAll', () => {
    it('should return all orders for admin', async () => {
      const mockOrders = [
        { id: '1', userId: 'user-1' },
        { id: '2', userId: 'user-2' },
      ];
      mockPrismaService.order.findMany.mockResolvedValue(mockOrders);

      const result = await service.findAll('admin-1', UserRole.ADMIN);

      expect(result).toEqual(mockOrders);
      expect(mockPrismaService.order.findMany).toHaveBeenCalledWith({
        where: {},
        include: {
          chatRoom: true,
          user: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
      });
    });

    it('should return only user orders for regular user', async () => {
      const userId = 'user-1';
      const mockOrders = [{ id: '1', userId }];
      mockPrismaService.order.findMany.mockResolvedValue(mockOrders);

      const result = await service.findAll(userId, UserRole.USER);

      expect(result).toEqual(mockOrders);
      expect(mockPrismaService.order.findMany).toHaveBeenCalledWith({
        where: { userId },
        include: {
          chatRoom: true,
          user: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
      });
    });
  });

  describe('findOne', () => {
    const orderId = 'order-123';
    const userId = 'user-123';

    it('should return order if user is admin', async () => {
      const mockOrder = { id: orderId, userId: 'other-user' };
      mockPrismaService.order.findUnique.mockResolvedValue(mockOrder);

      const result = await service.findOne(orderId, userId, UserRole.ADMIN);

      expect(result).toEqual(mockOrder);
    });

    it('should return order if user is owner', async () => {
      const mockOrder = { id: orderId, userId };
      mockPrismaService.order.findUnique.mockResolvedValue(mockOrder);

      const result = await service.findOne(orderId, userId, UserRole.USER);

      expect(result).toEqual(mockOrder);
    });

    it('should throw NotFoundException if order not found', async () => {
      mockPrismaService.order.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne(orderId, userId, UserRole.USER),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException if user is not owner', async () => {
      const mockOrder = { id: orderId, userId: 'other-user' };
      mockPrismaService.order.findUnique.mockResolvedValue(mockOrder);

      await expect(
        service.findOne(orderId, userId, UserRole.USER),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('updateStatus', () => {
    const orderId = 'order-123';

    it('completes a PROCESSING order whose chat is CLOSED in one conditional write', async () => {
      mockPrismaService.order.updateMany.mockResolvedValueOnce({ count: 1 });
      mockPrismaService.order.findUniqueOrThrow.mockResolvedValueOnce({
        id: orderId,
        status: OrderStatus.COMPLETED,
      });

      const result = await service.updateStatus(
        orderId,
        OrderStatus.COMPLETED,
        'admin-1',
      );

      expect(result.status).toBe(OrderStatus.COMPLETED);
      expect(mockPrismaService.outboxEvent.create).toHaveBeenCalledWith({
        data: {
          aggregateId: orderId,
          type: 'OrderCompleted',
          payload: { orderId, completedBy: 'admin-1' },
        },
      });
      expect(mockPrismaService.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: orderId,
          status: OrderStatus.PROCESSING,
          chatRoom: { is: { status: ChatRoomStatus.CLOSED } },
        },
        data: { status: OrderStatus.COMPLETED },
      });
    });

    it.each([OrderStatus.REVIEW, OrderStatus.PROCESSING])(
      'rejects setting %s directly',
      async (status) => {
        await expect(
          service.updateStatus(orderId, status, 'admin-1'),
        ).rejects.toThrow(BadRequestException);
        expect(mockPrismaService.order.updateMany).not.toHaveBeenCalled();
      },
    );

    it('records no event when the transition is refused', async () => {
      mockPrismaService.order.updateMany.mockResolvedValueOnce({ count: 0 });
      mockPrismaService.order.findUnique.mockResolvedValueOnce({
        id: orderId,
        status: OrderStatus.REVIEW,
      });

      await expect(
        service.updateStatus(orderId, OrderStatus.COMPLETED, 'admin-1'),
      ).rejects.toThrow(ConflictException);
      expect(mockPrismaService.outboxEvent.create).not.toHaveBeenCalled();
    });

    it('returns 409 when the order is not ready to complete', async () => {
      mockPrismaService.order.updateMany.mockResolvedValueOnce({ count: 0 });
      mockPrismaService.order.findUnique.mockResolvedValueOnce({
        id: orderId,
        status: OrderStatus.REVIEW,
      });

      await expect(
        service.updateStatus(orderId, OrderStatus.COMPLETED, 'admin-1'),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('getHistory', () => {
    it('returns the history oldest first after the access check', async () => {
      const history = [{ from: null, to: OrderStatus.REVIEW }];
      mockPrismaService.order.findUnique.mockResolvedValueOnce({
        id: 'order-123',
        userId: 'user-123',
      });
      mockPrismaService.orderStatusHistory.findMany.mockResolvedValueOnce(
        history,
      );

      await expect(
        service.getHistory('order-123', 'user-123', UserRole.USER),
      ).resolves.toBe(history);
      expect(
        mockPrismaService.orderStatusHistory.findMany,
      ).toHaveBeenCalledWith({
        where: { orderId: 'order-123' },
        orderBy: { at: 'asc' },
        select: { from: true, to: true, actorId: true, at: true },
      });
    });

    it('refuses users who neither own the order nor are admins', async () => {
      mockPrismaService.order.findUnique.mockResolvedValueOnce({
        id: 'order-123',
        userId: 'someone-else',
      });

      await expect(
        service.getHistory('order-123', 'user-123', UserRole.USER),
      ).rejects.toThrow(ForbiddenException);
      expect(
        mockPrismaService.orderStatusHistory.findMany,
      ).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('never writes a status through the general update', async () => {
      mockPrismaService.order.findUnique.mockResolvedValueOnce({
        id: 'order-123',
        userId: 'user-123',
      });
      mockPrismaService.order.update.mockResolvedValueOnce({ id: 'order-123' });

      await service.update(
        'order-123',
        { description: 'New' },
        'user-123',
        UserRole.USER,
      );

      expect(mockPrismaService.order.update).toHaveBeenCalledWith({
        where: { id: 'order-123' },
        data: { description: 'New' },
      });
    });
  });

  describe('remove', () => {
    const orderId = 'order-123';
    const userId = 'user-123';
    const mockOrder = { id: orderId, userId, status: OrderStatus.REVIEW };

    it('deletes a REVIEW order with its chat room and messages', async () => {
      mockPrismaService.order.findUnique.mockResolvedValueOnce(mockOrder);
      mockPrismaService.order.deleteMany.mockResolvedValueOnce({ count: 1 });

      const result = await service.remove(orderId, userId, UserRole.USER);

      const inReview = { id: orderId, status: OrderStatus.REVIEW };
      expect(result).toEqual(mockOrder);
      expect(mockPrismaService.message.deleteMany).toHaveBeenCalledWith({
        where: { chatRoom: { is: { order: { is: inReview } } } },
      });
      expect(mockPrismaService.chatRoom.deleteMany).toHaveBeenCalledWith({
        where: { order: { is: inReview } },
      });
      expect(mockPrismaService.order.deleteMany).toHaveBeenCalledWith({
        where: inReview,
      });
    });

    it('returns 409 when the order is no longer in REVIEW', async () => {
      mockPrismaService.order.findUnique
        .mockResolvedValueOnce({ ...mockOrder, status: OrderStatus.PROCESSING })
        .mockResolvedValueOnce({
          ...mockOrder,
          status: OrderStatus.PROCESSING,
        });
      mockPrismaService.order.deleteMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.remove(orderId, userId, UserRole.USER),
      ).rejects.toThrow(ConflictException);
    });
  });
});
