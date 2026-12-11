import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus } from '@prisma/client';

export class ErrorResponseDto {
  @ApiProperty({ example: 400 })
  statusCode: number;

  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
    description: 'One message, or one per failed field for validation errors',
    example: ['quantity must not be less than 1'],
  })
  message: string | string[];

  @ApiPropertyOptional({
    example: 'Bad Request',
    description: 'Absent on 401 responses',
  })
  error?: string;
}

export class ConflictResponseDto extends ErrorResponseDto {
  @ApiProperty({ example: 409 })
  declare statusCode: number;

  @ApiProperty({
    example:
      'Cannot move order from REVIEW to COMPLETED: the order is not PROCESSING',
  })
  declare message: string;

  @ApiProperty({ example: 'Conflict' })
  declare error: string;

  @ApiPropertyOptional({
    enum: OrderStatus,
    description: "The order's status when the request was refused",
  })
  currentStatus?: OrderStatus;
}
