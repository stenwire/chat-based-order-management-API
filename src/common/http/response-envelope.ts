import { applyDecorators, HttpStatus, SetMetadata, Type } from '@nestjs/common';
import { ApiExtraModels, ApiResponse, getSchemaPath } from '@nestjs/swagger';

import { API_PREFIX } from '../../config/api-prefix';

export const RESPONSE_MESSAGE = 'http:response-message';

// Kept in their original format for existing clients. Matched by path
// because malformed-JSON errors are raised before a route is chosen.
export const RAW_RESPONSE_ROUTES = new Set(
  ['signup', 'signin', 'refresh'].map((r) => `POST /${API_PREFIX}/auth/${r}`),
);

export const isRawResponseRoute = (req: { method: string; path: string }) =>
  RAW_RESPONSE_ROUTES.has(`${req.method} ${req.path.replace(/\/+$/, '')}`);
export const DEFAULT_SUCCESS_MESSAGE = 'Request successful';

export interface SuccessBody<T = unknown> {
  status: 'success';
  message: string;
  data: T;
}

// "failed" for request errors (4xx), "error" for server faults (5xx).
export interface FailureBody {
  status: 'failed' | 'error';
  message: string;
  data: Record<string, unknown> | null;
}

interface SuccessResponseOptions {
  status?: HttpStatus;
  description?: string;
  type?: Type<unknown>;
  isArray?: boolean;
}

// Sets the envelope's message for a route and documents its response.
export function SuccessResponse(
  message: string,
  {
    status = HttpStatus.OK,
    description,
    type,
    isArray = false,
  }: SuccessResponseOptions = {},
) {
  const data = !type
    ? { type: 'object', nullable: true, example: null }
    : isArray
      ? { type: 'array', items: { $ref: getSchemaPath(type) } }
      : { $ref: getSchemaPath(type) };

  return applyDecorators(
    SetMetadata(RESPONSE_MESSAGE, message),
    ...(type ? [ApiExtraModels(type)] : []),
    ApiResponse({
      status,
      description: description ?? message,
      schema: {
        type: 'object',
        required: ['status', 'message', 'data'],
        properties: {
          status: { type: 'string', enum: ['success'] },
          message: { type: 'string', example: message },
          data,
        },
      },
    }),
  );
}
