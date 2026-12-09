import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { WsException } from '@nestjs/websockets';
import {
  ChatsGateway,
  extractHandshakeToken,
  MESSAGE_RATE_LIMIT,
} from './chats.gateway';
import { ChatsService } from './chats.service';
import { AccessTokenService } from '../auth/access-token.service';

const mockChatsService = {
  assertCanJoin: jest.fn(),
  getChatHistory: jest.fn(),
  saveMessage: jest.fn(),
  closeChat: jest.fn(),
};

const mockAccessTokens = { verify: jest.fn() };

const owner = { id: 'user1', email: 'u@example.com', role: UserRole.USER };

const makeClient = (handshake: Record<string, unknown> = {}): any => ({
  handshake: { query: {}, auth: {}, headers: {}, ...handshake },
  data: {},
  join: jest.fn(),
  emit: jest.fn(),
  disconnect: jest.fn(),
});

describe('ChatsGateway', () => {
  let gateway: ChatsGateway;

  beforeEach(async () => {
    jest.resetAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ChatsGateway,
        { provide: ChatsService, useValue: mockChatsService },
        { provide: AccessTokenService, useValue: mockAccessTokens },
      ],
    }).compile();

    gateway = module.get<ChatsGateway>(ChatsGateway);
  });

  describe('extractHandshakeToken', () => {
    it('prefers handshake.auth.token', () => {
      const client = makeClient({
        auth: { token: 'from-auth' },
        headers: { authorization: 'Bearer from-header' },
      });
      expect(extractHandshakeToken(client)).toBe('from-auth');
    });

    it('falls back to the Authorization header', () => {
      const client = makeClient({
        headers: { authorization: 'Bearer from-header' },
      });
      expect(extractHandshakeToken(client)).toBe('from-header');
    });

    it('returns undefined when no token is sent', () => {
      expect(extractHandshakeToken(makeClient())).toBeUndefined();
    });
  });

  describe('handleConnection', () => {
    it('joins the room as the token subject and sends history', async () => {
      const client = makeClient({
        auth: { token: 'valid' },
        query: { oid: 'order1', uid: 'spoofed' },
      });
      mockAccessTokens.verify.mockResolvedValueOnce(owner);
      mockChatsService.getChatHistory.mockResolvedValueOnce(['message1']);

      await gateway.handleConnection(client);

      expect(mockChatsService.assertCanJoin).toHaveBeenCalledWith(
        'order1',
        'user1',
      );
      expect(client.data).toEqual({ user: owner, orderId: 'order1' });
      expect(client.join).toHaveBeenCalledWith('room:order1');
      expect(client.emit).toHaveBeenCalledWith('chatHistory', ['message1']);
    });

    it('rejects a missing token', async () => {
      const client = makeClient({ query: { oid: 'order1' } });

      await gateway.handleConnection(client);

      expect(client.emit).toHaveBeenCalledWith('error', {
        message: 'Missing access token',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(mockAccessTokens.verify).not.toHaveBeenCalled();
    });

    it('rejects an invalid token', async () => {
      const client = makeClient({
        auth: { token: 'bad' },
        query: { oid: 'order1' },
      });
      mockAccessTokens.verify.mockRejectedValueOnce(
        new UnauthorizedException('Invalid or expired access token'),
      );

      await gateway.handleConnection(client);

      expect(client.emit).toHaveBeenCalledWith('error', {
        message: 'Invalid or expired access token',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });

    it('rejects users who may not join the room', async () => {
      const client = makeClient({
        auth: { token: 'valid' },
        query: { oid: 'order1' },
      });
      mockAccessTokens.verify.mockResolvedValueOnce(owner);
      mockChatsService.assertCanJoin.mockRejectedValueOnce(
        new ForbiddenException('Access denied'),
      );

      await gateway.handleConnection(client);

      expect(client.join).not.toHaveBeenCalled();
      expect(client.emit).toHaveBeenCalledWith('error', {
        message: 'Access denied',
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });
  });

  describe('handleMessage', () => {
    const joined = () => {
      const client = makeClient();
      client.data = { user: owner, orderId: 'order1' };
      return client;
    };

    beforeEach(() => {
      gateway.server = { to: jest.fn(() => ({ emit: jest.fn() })) } as any;
      mockChatsService.saveMessage.mockImplementation(
        async (userId, orderId, content) => ({ id: 'm', userId, content }),
      );
    });

    it('refuses messages before the handshake check completes', async () => {
      await expect(
        gateway.handleMessage(makeClient(), { content: 'hello' }),
      ).rejects.toThrow(new WsException('Not authenticated'));
      expect(mockChatsService.saveMessage).not.toHaveBeenCalled();
    });

    it('saves and acks with the stored message', async () => {
      const result = await gateway.handleMessage(joined(), { content: 'hi' });

      expect(result).toEqual({
        success: true,
        message: { id: 'm', userId: 'user1', content: 'hi' },
      });
    });

    it('rate-limits each socket without saving the excess', async () => {
      const client = joined();
      for (let i = 0; i < MESSAGE_RATE_LIMIT.limit; i++) {
        await gateway.handleMessage(client, { content: `m${i}` });
      }

      await expect(
        gateway.handleMessage(client, { content: 'one too many' }),
      ).rejects.toThrow(/Rate limit exceeded/);
      expect(mockChatsService.saveMessage).toHaveBeenCalledTimes(
        MESSAGE_RATE_LIMIT.limit,
      );

      await expect(
        gateway.handleMessage(joined(), { content: 'other socket' }),
      ).resolves.toMatchObject({ success: true });
    });
  });

  describe('closeChat', () => {
    const room = { id: 'room1', orderId: 'order1', closingSummary: 'done' };
    let emit: jest.Mock;
    let disconnectSockets: jest.Mock;

    beforeEach(() => {
      emit = jest.fn();
      disconnectSockets = jest.fn();
      gateway.server = {
        to: jest.fn(() => ({ emit })),
        in: jest.fn(() => ({ disconnectSockets })),
      } as any;
    });

    it('notifies and disconnects the room when it closes', async () => {
      mockChatsService.closeChat.mockResolvedValueOnce({
        chatRoom: room,
        changed: true,
      });

      await gateway.closeChat({ orderId: 'order1' }, 'admin1', 'done');
      await new Promise((resolve) => setImmediate(resolve));

      expect(emit).toHaveBeenCalledWith('chatClosed', {
        orderId: 'order1',
        closingSummary: 'done',
      });
      expect(disconnectSockets).toHaveBeenCalledWith(true);
    });

    it('stays silent when the room was already closed', async () => {
      mockChatsService.closeChat.mockResolvedValueOnce({
        chatRoom: room,
        changed: false,
      });

      await gateway.closeChat({ orderId: 'order1' }, 'admin1', 'again');
      await new Promise((resolve) => setImmediate(resolve));

      expect(emit).not.toHaveBeenCalled();
      expect(disconnectSockets).not.toHaveBeenCalled();
    });

    it('propagates a non-admin close to the ack filter', async () => {
      mockChatsService.closeChat.mockRejectedValueOnce(
        new ForbiddenException('Only the assigned admin can close this chat'),
      );
      const client = makeClient();
      client.data = { user: owner, orderId: 'order1' };

      await expect(
        gateway.handleCloseChat(client, { closingSummary: 'done' }),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
