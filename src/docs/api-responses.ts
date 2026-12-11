import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiBearerAuth, ApiResponse } from '@nestjs/swagger';
import { ConflictResponseDto, ErrorResponseDto } from './error-response.dto';

export const ApiError = (status: HttpStatus, description: string) =>
  ApiResponse({ status, description, type: ErrorResponseDto });

export const ApiConflict = (description: string) =>
  ApiResponse({
    status: HttpStatus.CONFLICT,
    description,
    type: ConflictResponseDto,
  });

export const ApiValidationError = (description = 'Invalid request body') =>
  ApiError(HttpStatus.BAD_REQUEST, description);

export const ApiNotFound = (what: string) =>
  ApiError(HttpStatus.NOT_FOUND, `${what} not found`);

export const ApiForbidden = (description: string) =>
  ApiError(HttpStatus.FORBIDDEN, description);

// For controllers or routes behind JwtAuthGuard.
export const ApiAccessToken = () =>
  applyDecorators(
    ApiBearerAuth(),
    ApiError(
      HttpStatus.UNAUTHORIZED,
      'Missing, invalid or expired access token',
    ),
  );
