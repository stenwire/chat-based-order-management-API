import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  HttpStatus,
} from '@nestjs/common';
import { OrdersService } from './orders.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { UpdateOrderDto } from './dto/update-order.dto';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '@prisma/client';
import { GetCurrentUser } from '../auth/decorators/get-current-user.decorator';
import { ApiTags, ApiOperation, ApiResponse, ApiParam } from '@nestjs/swagger';
import { OrderDetailsDto, OrderResponseDto } from './dto/order-response.dto';
import {
  ApiAccessToken,
  ApiConflict,
  ApiForbidden,
  ApiNotFound,
  ApiValidationError,
} from '../docs/api-responses';

const ApiOrderId = () =>
  ApiParam({ name: 'id', description: 'Order ID', format: 'uuid' });
const NOT_YOURS = 'The order belongs to another customer';
import { OrderStatusHistoryDto } from './dto/order-status-history.dto';

@ApiTags('orders')
@Controller(`orders`)
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiAccessToken()
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post()
  @ApiOperation({
    summary: 'Place an order',
    description:
      'Creates the order in `REVIEW` and opens its chat room, assigned to the admin with the fewest open chats (or unassigned if there are no admins). Publishes `OrderCreated`.',
  })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'The new order',
    type: OrderResponseDto,
  })
  @ApiValidationError()
  async create(
    @Body() createOrderDto: CreateOrderDto,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    return this.ordersService.create(user.id, createOrderDto);
  }

  @Get()
  @ApiOperation({
    summary: 'List orders',
    description:
      "Customers get their own orders; admins get everyone's. Each includes its chat room and customer.",
  })
  @ApiResponse({ status: HttpStatus.OK, type: [OrderDetailsDto] })
  async findAll(@GetCurrentUser() user: { id: string; role: UserRole }) {
    return this.ordersService.findAll(user.id, user.role);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get an order',
    description: 'For its customer and admins.',
  })
  @ApiOrderId()
  @ApiResponse({ status: HttpStatus.OK, type: OrderDetailsDto })
  @ApiForbidden(NOT_YOURS)
  @ApiNotFound('Order')
  async findOne(
    @Param('id') id: string,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    return this.ordersService.findOne(id, user.id, user.role);
  }

  @Get(':id/history')
  @ApiOperation({
    summary: "Get an order's status history",
    description:
      'Every status change, oldest first, starting with the creation entry (`from: null`). For its customer and admins.',
  })
  @ApiOrderId()
  @ApiResponse({ status: HttpStatus.OK, type: [OrderStatusHistoryDto] })
  @ApiForbidden(NOT_YOURS)
  @ApiNotFound('Order')
  async getHistory(
    @Param('id') id: string,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    return this.ordersService.getHistory(id, user.id, user.role);
  }

  @Patch(':id')
  @ApiOperation({
    summary: "Update an order's details",
    description:
      'Changes any of `description`, `specifications`, `quantity` and `metadata`. The status cannot be changed here: sending `status` returns 400.',
  })
  @ApiOrderId()
  @ApiResponse({ status: HttpStatus.OK, type: OrderResponseDto })
  @ApiValidationError('Invalid fields, or `status` was sent')
  @ApiForbidden(NOT_YOURS)
  @ApiNotFound('Order')
  async update(
    @Param('id') id: string,
    @Body() updateOrderDto: UpdateOrderDto,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    return this.ordersService.update(id, updateOrderDto, user.id, user.role);
  }

  @Patch(':id/status')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'Complete an order (admin)',
    description:
      'Moves a `PROCESSING` order whose chat is closed to `COMPLETED` and publishes `OrderCompleted`. Only `COMPLETED` can be set; `PROCESSING` is reached by closing the chat.',
  })
  @ApiOrderId()
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The completed order',
    type: OrderResponseDto,
  })
  @ApiValidationError('`status` is not `COMPLETED`')
  @ApiForbidden('Not an admin')
  @ApiNotFound('Order')
  @ApiConflict(
    'The order is not `PROCESSING` with a closed chat, for example because a concurrent request completed it first',
  )
  async updateStatus(
    @Param('id') id: string,
    @Body() { status }: UpdateOrderStatusDto,
    @GetCurrentUser('id') adminId: string,
  ) {
    return this.ordersService.updateStatus(id, status, adminId);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete an order',
    description:
      'Only while the order is in `REVIEW`. Also deletes its chat room and messages.',
  })
  @ApiOrderId()
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The deleted order',
    type: OrderDetailsDto,
  })
  @ApiForbidden(NOT_YOURS)
  @ApiNotFound('Order')
  @ApiConflict('The order is no longer in `REVIEW`')
  async remove(
    @Param('id') id: string,
    @GetCurrentUser() user: { id: string; role: UserRole },
  ) {
    return this.ordersService.remove(id, user.id, user.role);
  }
}
