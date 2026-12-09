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
import { Order, OrderStatus, Prisma, UserRole } from '@prisma/client';
import { FindOrderDto } from './dto/find-order-dto';
import { applyTransition, findTransition } from './order-state';

@Injectable()
export class OrdersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, createOrderDto: CreateOrderDto): Promise<Order> {
    // Create the order and its associated chat room in a transaction
    return this.prisma.$transaction(async (prisma) => {
      // Create the order
      const order = await prisma.order.create({
        data: {
          ...(createOrderDto as Prisma.OrderUncheckedCreateInput),
          userId,
          status: OrderStatus.REVIEW,
        },
      });

      // Find an available admin for the chat room
      const admin = await prisma.user.findFirst({
        where: { role: UserRole.ADMIN },
      });

      if (!admin) {
        throw new ForbiddenException('No admin available to handle the order');
      }

      // Create the associated chat room
      await prisma.chatRoom.create({
        data: {
          orderId: order.id,
          adminId: admin.id,
          userId: userId,
          status: 'OPEN',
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

  // REVIEW -> PROCESSING happens only when the assigned admin closes the
  // chat, so COMPLETED is the only status this endpoint can set.
  async updateStatus(id: string, status: OrderStatus): Promise<Order> {
    const transition = findTransition(status, 'ADMIN');

    if (!transition) {
      throw new BadRequestException(
        `Status ${status} cannot be set directly; only ${OrderStatus.COMPLETED} is allowed here`,
      );
    }

    return this.prisma.$transaction((tx) =>
      applyTransition(tx, id, transition),
    );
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
