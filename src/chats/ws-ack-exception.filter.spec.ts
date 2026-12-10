import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { WsAckExceptionFilter } from './ws-ack-exception.filter';

describe('WsAckExceptionFilter', () => {
  const filter = new WsAckExceptionFilter();
  const client = { emit: jest.fn() };

  const hostWith = (ack?: jest.Mock): any => ({
    getArgByIndex: (index: number) => [client, {}, ack][index],
    switchToWs: () => ({ getClient: () => client }),
  });

  beforeEach(() => jest.clearAllMocks());

  it.each([
    [new WsException('Rate limit exceeded'), 'Rate limit exceeded'],
    [new ForbiddenException('Access denied'), 'Access denied'],
    [
      new BadRequestException(['content cannot be empty', 'too long']),
      'content cannot be empty; too long',
    ],
  ])('acks %p as a failure', (exception, error) => {
    const ack = jest.fn();

    filter.catch(exception, hostWith(ack));

    expect(ack).toHaveBeenCalledWith({ success: false, error });
  });

  it('hides unexpected errors from the client', () => {
    const ack = jest.fn();
    jest.spyOn(filter['logger'], 'error').mockImplementation(() => undefined);

    filter.catch(new Error('connection string leaked'), hostWith(ack));

    expect(ack).toHaveBeenCalledWith({
      success: false,
      error: 'Internal server error',
    });
  });

  it('emits an exception event when the client sent no ack', () => {
    filter.catch(new WsException('nope'), hostWith());

    expect(client.emit).toHaveBeenCalledWith('exception', { error: 'nope' });
  });
});
