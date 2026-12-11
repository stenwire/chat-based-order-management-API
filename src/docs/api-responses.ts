import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiBearerAuth, ApiResponse } from '@nestjs/swagger';
import {
  ConflictResponseDto,
  ErrorResponseDto,
  LegacyErrorResponseDto,
  ValidationErrorResponseDto,
} from './error-response.dto';

export const ApiError = (status: HttpStatus, description: string) =>
  ApiResponse({ status, description, type: ErrorResponseDto });

export const ApiLegacyError = (status: HttpStatus, description: string) =>
  ApiResponse({ status, description, type: LegacyErrorResponseDto });

export const ApiConflict = (description: string) =>
  ApiResponse({
    status: HttpStatus.CONFLICT,
    description,
    type: ConflictResponseDto,
  });

// `examples` maps an example's title to the validation messages it returns.
export const ApiValidationError = (
  description = 'Invalid request body',
  examples?: Record<string, string[]>,
) =>
  ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description,
    type: ValidationErrorResponseDto,
    ...(examples && {
      examples: Object.fromEntries(
        Object.entries(examples).map(([summary, message]) => [
          summary,
          {
            summary,
            value: {
              status: 'failed',
              message: 'Validation failed',
              data: { errors: message },
            },
          },
        ]),
      ),
    }),
  });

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
