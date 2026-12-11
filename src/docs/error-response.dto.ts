import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus } from '@prisma/client';

export class ErrorResponseDto {
  @ApiProperty({
    enum: ['failed', 'error'],
    description:
      '`failed` for request errors (4xx), `error` for server faults (5xx)',
    example: 'failed',
  })
  status: 'failed' | 'error';

  @ApiProperty({ example: 'Order 3f2b1c9e-… not found' })
  message: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: null,
    description: 'Null, or details about the error',
  })
  data: object | null;
}

export class ValidationErrorsDto {
  @ApiProperty({
    type: [String],
    description: 'One message per failed rule',
    example: ['quantity must not be less than 1'],
  })
  errors: string[];
}

export class ValidationErrorResponseDto extends ErrorResponseDto {
  @ApiProperty({
    example: 'Validation failed',
    description:
      '`Validation failed` when the body or query failed validation; otherwise what was wrong',
  })
  declare message: string;

  @ApiProperty({
    type: ValidationErrorsDto,
    nullable: true,
    description: 'The failed rules on a validation error; null for other 400s',
  })
  declare data: ValidationErrorsDto | null;
}

export class ConflictDetailsDto {
  @ApiPropertyOptional({
    enum: OrderStatus,
    description: "The order's status when the request was refused",
  })
  currentStatus?: OrderStatus;
}

export class ConflictResponseDto extends ErrorResponseDto {
  @ApiProperty({
    example:
      'Cannot move order from REVIEW to COMPLETED: the order is not PROCESSING',
  })
  declare message: string;

  @ApiProperty({
    type: ConflictDetailsDto,
    nullable: true,
    description: 'For order conflicts, the order’s current status',
  })
  declare data: ConflictDetailsDto | null;
}
