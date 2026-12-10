import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { WsException } from '@nestjs/websockets';
import {
  ChatsGateway,
  extractHandshakeToken,
  MESSAGE_RATE_LIMIT,
  TOKEN_EXPIRED_MESSAGE,
} from './chats.gateway';
import { ChatsService } from './chats.service';
import { AccessTokenService } from '../auth/access-token.service';

const mockChatsService = {
  assertCanJoin: jest.fn(),
  getHistoryPage: jest.fn(),
  saveMessage: jest.fn(),
  closeChat: jest.fn(),
};

const mockAccessTokens = { verify: jest.fn() };

const owner = { id: 'user1', email: 'u@example.com', role: UserRole.USER };

let nextClientId = 0;
const makeClient = (handshake: Record<string, unknown> = {}): any => ({
  id: `socket-${++nextClientId}`,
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
      mockAccessTokens.verify.mockResolvedValueOnce({
        user: owner,
        expiresAt: null,
      });
      const page = { messages: ['message1'], hasMore: false, nextBefore: null };
      mockChatsService.getHistoryPage.mockResolvedValueOnce(page);

      await gateway.handleConnection(client);

      expect(mockChatsService.assertCanJoin).toHaveBeenCalledWith(
        'order1',
        'user1',
      );
      expect(client.data).toEqual({
        user: owner,
        orderId: 'order1',
        tokenExpiresAt: null,
      });
      expect(client.join).toHaveBeenCalledWith('room:order1');
      expect(mockChatsService.getHistoryPage).toHaveBeenCalledWith({
        orderId: 'order1',
      });
      expect(client.emit).toHaveBeenCalledWith('chatHistory', page);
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
      mockAccessTokens.verify.mockResolvedValueOnce({
        user: owner,
        expiresAt: null,
      });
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

  describe('token expiry', () => {
    const connect = async (expiresInMs: number) => {
      const client = makeClient({
        auth: { token: 'valid' },
        query: { oid: 'order1' },
      });
      mockAccessTokens.verify.mockResolvedValueOnce({
        user: owner,
        expiresAt: Date.now() + expiresInMs,
      });
      mockChatsService.getHistoryPage.mockResolvedValueOnce({ messages: [] });
      await gateway.handleConnection(client);
      return client;
    };

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('disconnects the socket when its access token expires', async () => {
      const client = await connect(60_000);

      jest.advanceTimersByTime(59_999);
      expect(client.disconnect).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(client.emit).toHaveBeenCalledWith('error', {
        message: TOKEN_EXPIRED_MESSAGE,
      });
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });

    it('rejects events once the token has expired', async () => {
      const client = await connect(1_000);
      jest.setSystemTime(Date.now() + 1_000);

      await expect(gateway.handleLoadHistory(client, {})).rejects.toThrow(
        TOKEN_EXPIRED_MESSAGE,
      );
    });

    it('stops the timer when the socket disconnects', async () => {
      const client = await connect(60_000);

      gateway.handleDisconnect(client);
      jest.advanceTimersByTime(60_000);

      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('extends the session with a fresh token for the same user', async () => {
      const client = await connect(60_000);
      const expiresAt = Date.now() + 15 * 60_000;
      mockAccessTokens.verify.mockResolvedValueOnce({
        user: owner,
        expiresAt,
      });

      await expect(
        gateway.handleReauthenticate(client, { token: 'fresh' }),
      ).resolves.toEqual({
        success: true,
        expiresAt: new Date(expiresAt).toISOString(),
      });

      jest.advanceTimersByTime(60_000);
      expect(client.disconnect).not.toHaveBeenCalled();
      jest.advanceTimersByTime(14 * 60_000);
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });

    it("refuses another user's token and keeps the old expiry", async () => {
      const client = await connect(60_000);
      mockAccessTokens.verify.mockResolvedValueOnce({
        user: { ...owner, id: 'someone-else' },
        expiresAt: Date.now() + 15 * 60_000,
      });

      await expect(
        gateway.handleReauthenticate(client, { token: 'other' }),
      ).rejects.toThrow('Token belongs to a different user');
      expect(client.data.user).toEqual(owner);

      jest.advanceTimersByTime(60_000);
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });

    it('re-arms a timer that would overflow setTimeout', async () => {
      const client = await connect(2 ** 31 + 5_000);

      jest.advanceTimersByTime(2 ** 31 - 1);
      expect(client.disconnect).not.toHaveBeenCalled();

      jest.advanceTimersByTime(5_001);
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });
  });

  describe('handleMessage', () => {
    let emit: jest.Mock;
    const joined = () => {
      const client = makeClient();
      client.data = { user: owner, orderId: 'order1' };
      return client;
    };
    const payload = (content: string, clientMessageId = `id-${content}`) => ({
      content,
      clientMessageId,
    });

    beforeEach(() => {
      emit = jest.fn();
      gateway.server = { to: jest.fn(() => ({ emit })) } as any;
      mockChatsService.saveMessage.mockImplementation(
        async (userId, orderId, content, clientMessageId) => ({
          message: { id: 'm', userId, content, clientMessageId },
          created: true,
        }),
      );
    });

    it('refuses messages before the handshake check completes', async () => {
      await expect(
        gateway.handleMessage(makeClient(), payload('hello')),
      ).rejects.toThrow(new WsException('Not authenticated'));
      expect(mockChatsService.saveMessage).not.toHaveBeenCalled();
    });

    it('saves, broadcasts and acks with the stored message', async () => {
      const result = await gateway.handleMessage(joined(), payload('hi'));

      const message = {
        id: 'm',
        userId: 'user1',
        content: 'hi',
        clientMessageId: 'id-hi',
      };
      expect(mockChatsService.saveMessage).toHaveBeenCalledWith(
        'user1',
        'order1',
        'hi',
        'id-hi',
      );
      expect(emit).toHaveBeenCalledWith('message', message);
      expect(result).toEqual({ success: true, message, duplicate: false });
    });

    it('acks a resend with the stored message without broadcasting it again', async () => {
      const stored = { id: 'm', content: 'hi', clientMessageId: 'id-hi' };
      mockChatsService.saveMessage.mockResolvedValueOnce({
        message: stored,
        created: false,
      });

      const result = await gateway.handleMessage(joined(), payload('hi'));

      expect(emit).not.toHaveBeenCalled();
      expect(result).toEqual({
        success: true,
        message: stored,
        duplicate: true,
      });
    });

    it('rate-limits each socket without saving the excess', async () => {
      const client = joined();
      for (let i = 0; i < MESSAGE_RATE_LIMIT.limit; i++) {
        await gateway.handleMessage(client, payload(`m${i}`));
      }

      await expect(
        gateway.handleMessage(client, payload('one too many')),
      ).rejects.toThrow(/Rate limit exceeded/);
      expect(mockChatsService.saveMessage).toHaveBeenCalledTimes(
        MESSAGE_RATE_LIMIT.limit,
      );

      await expect(
        gateway.handleMessage(joined(), payload('other socket')),
      ).resolves.toMatchObject({ success: true });
    });
  });

  describe('handleLoadHistory', () => {
    it('returns the requested page of the joined room', async () => {
      const client = makeClient();
      client.data = { user: owner, orderId: 'order1' };
      const page = { messages: [], hasMore: false, nextBefore: null };
      mockChatsService.getHistoryPage.mockResolvedValueOnce(page);

      const result = await gateway.handleLoadHistory(client, {
        before: 'm-1',
        limit: 20,
      });

      expect(mockChatsService.getHistoryPage).toHaveBeenCalledWith(
        { orderId: 'order1' },
        { before: 'm-1', limit: 20 },
      );
      expect(result).toEqual({ success: true, ...page });
    });

    it('requires a joined socket', async () => {
      await expect(gateway.handleLoadHistory(makeClient(), {})).rejects.toThrow(
        'Not authenticated',
      );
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
