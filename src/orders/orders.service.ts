import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { UpdateOrderDto } from './dto/update-order.dto';
import {
  ChatRoomStatus,
  Order,
  OrderStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { FindOrderDto } from './dto/find-order-dto';
import { OrderStatusHistoryDto } from './dto/order-status-history.dto';
import { applyTransition, findTransition } from './order-state';
import { findLeastLoadedAdmin } from './admin-assignment';
import { recordEvent } from '../events/domain-events';

@Injectable()
export class OrdersService {
  constructor(private readonly prisma: PrismaService) {}

  // With no admins the order is still created; its room stays unassigned
  // until an admin claims it (POST /chatrooms/:id/claim).
  async create(userId: string, createOrderDto: CreateOrderDto): Promise<Order> {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          ...(createOrderDto as Prisma.OrderUncheckedCreateInput),
          userId,
          status: OrderStatus.REVIEW,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          from: null,
          to: order.status,
          actorId: userId,
        },
      });

      const adminId = await findLeastLoadedAdmin(tx);
      await tx.chatRoom.create({
        data: {
          orderId: order.id,
          adminId,
          userId,
          status: ChatRoomStatus.OPEN,
        },
      });

      await recordEvent(tx, {
        type: 'OrderCreated',
        aggregateId: order.id,
        payload: {
          orderId: order.id,
          userId,
          adminId,
          quantity: order.quantity,
          description: order.description,
        },
      });

      return order;
    });
  }

  async findAll(userId: string, userRole: UserRole): Promise<FindOrderDto[]> {
    const where = userRole === UserRole.ADMIN ? {} : { userId };

    return this.prisma.order.findMany({
      where,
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
  }

  async findOne(
    id: string,
    userId: string,
    userRole: UserRole,
  ): Promise<FindOrderDto> {
    const order = await this.prisma.order.findUnique({
      where: { id },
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

    if (!order) {
      throw new NotFoundException(`Order ${id} not found`);
    }

    // Check if user has access to this order
    if (userRole !== UserRole.ADMIN && order.userId !== userId) {
      throw new ForbiddenException('You do not have access to this order');
    }

    return order as FindOrderDto;
  }

  async update(
    id: string,
    updateOrderDto: UpdateOrderDto,
    userId: string,
    userRole: UserRole,
  ): Promise<Order> {
    await this.findOne(id, userId, userRole);

    return this.prisma.order.update({
      where: { id },
      data: updateOrderDto as Prisma.OrderUpdateInput,
    });
  }

  async getHistory(
    id: string,
    userId: string,
    userRole: UserRole,
  ): Promise<OrderStatusHistoryDto[]> {
    await this.findOne(id, userId, userRole);

    return this.prisma.orderStatusHistory.findMany({
      where: { orderId: id },
      orderBy: { at: 'asc' },
      select: { from: true, to: true, actorId: true, at: true },
    });
  }

  // REVIEW -> PROCESSING happens only when the assigned admin closes the
  // chat, so COMPLETED is the only status this endpoint can set.
  async updateStatus(
    id: string,
    status: OrderStatus,
    actorId: string,
  ): Promise<Order> {
    const transition = findTransition(status, 'ADMIN');

    if (!transition) {
      throw new BadRequestException(
        `Status ${status} cannot be set directly; only ${OrderStatus.COMPLETED} is allowed here`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const order = await applyTransition(tx, id, transition, actorId);
      await recordEvent(tx, {
        type: 'OrderCompleted',
        aggregateId: id,
        payload: { orderId: id, completedBy: actorId },
      });
      return order;
    });
  }

  async remove(id: string, userId: string, userRole: UserRole) {
    const order = await this.findOne(id, userId, userRole);

    // Conditional deletes: if the order leaves REVIEW concurrently, the
    // final delete matches nothing and the whole transaction rolls back.
    return this.prisma.$transaction(async (tx) => {
      const inReview = { id, status: OrderStatus.REVIEW };

      await tx.message.deleteMany({
        where: { chatRoom: { is: { order: { is: inReview } } } },
      });
      await tx.chatRoom.deleteMany({ where: { order: { is: inReview } } });
      const { count } = await tx.order.deleteMany({ where: inReview });

      if (count === 0) {
        const current = await tx.order.findUnique({ where: { id } });
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          message: `Only orders in ${OrderStatus.REVIEW} can be deleted`,
          currentStatus: current?.status,
        });
      }

      return order;
    });
  }
}
