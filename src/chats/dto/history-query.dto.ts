import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export const HISTORY_PAGE_SIZE = 50;

export class HistoryQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      "Return messages older than this message ID: the previous page's `nextBefore`",
  })
  @IsOptional()
  @IsUUID()
  before?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: HISTORY_PAGE_SIZE,
    default: HISTORY_PAGE_SIZE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(HISTORY_PAGE_SIZE)
  limit?: number;
}
