import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { IsInt, Min } from 'class-validator';
import {
  EnvelopeExceptionFilter,
  statusOf,
  toFailureBody,
} from './envelope-exception.filter';

class QuantityDto {
  @IsInt()
  @Min(1)
  quantity: number;
}

const body = (exception: unknown) =>
  toFailureBody(exception, statusOf(exception));

describe('EnvelopeExceptionFilter', () => {
  it('reports a request error as failed with its message', () => {
    expect(body(new NotFoundException('Order o1 not found'))).toEqual({
      status: 'failed',
      message: 'Order o1 not found',
      data: null,
    });
  });

  it('puts validation errors in data.errors', async () => {
    const error = await new ValidationPipe()
      .transform({ quantity: 0 }, { type: 'body', metatype: QuantityDto })
      .catch((e: unknown) => e);

    expect(statusOf(error)).toBe(400);
    expect(body(error)).toEqual({
      status: 'failed',
      message: 'Validation failed',
      data: { errors: ['quantity must not be less than 1'] },
    });
  });

  it('keeps extra details such as currentStatus in data', () => {
    const conflict = new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      message: 'Only orders in REVIEW can be deleted',
      currentStatus: 'COMPLETED',
    });

    expect(body(conflict)).toEqual({
      status: 'failed',
      message: 'Only orders in REVIEW can be deleted',
      data: { currentStatus: 'COMPLETED' },
    });
  });

  it('uses the default message when none is given', () => {
    expect(body(new UnauthorizedException())).toEqual({
      status: 'failed',
      message: 'Unauthorized',
      data: null,
    });
  });

  it('keeps middleware errors such as malformed JSON as request errors', () => {
    const parseError = Object.assign(new SyntaxError('Unexpected token }'), {
      statusCode: 400,
    });

    expect(statusOf(parseError)).toBe(400);
    expect(body(parseError)).toEqual({
      status: 'failed',
      message: 'Unexpected token }',
      data: null,
    });
  });

  it('hides the details of unexpected errors', () => {
    const crash = new Error('connection refused at 10.0.0.5');

    expect(statusOf(crash)).toBe(500);
    expect(body(crash)).toEqual({
      status: 'error',
      message: 'Internal server error',
      data: null,
    });
  });

  it('writes the body with the HTTP status code', () => {
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const host = {
      getType: () => 'http',
      switchToHttp: () => ({ getResponse: () => ({ status }) }),
    } as unknown as ArgumentsHost;

    new EnvelopeExceptionFilter().catch(new BadRequestException('Nope'), host);

    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      status: 'failed',
      message: 'Nope',
      data: null,
    });
  });
});
