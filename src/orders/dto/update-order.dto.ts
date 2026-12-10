import { ApiHideProperty, PartialType } from '@nestjs/swagger';
import { IsEmpty } from 'class-validator';
import { CreateOrderDto } from './create-order.dto';

export class UpdateOrderDto extends PartialType(CreateOrderDto) {
  // Declared only so it is rejected instead of silently stripped.
  @ApiHideProperty()
  @IsEmpty({
    message: 'status cannot be changed here; use PATCH /orders/:id/status',
  })
  status?: never;
}
