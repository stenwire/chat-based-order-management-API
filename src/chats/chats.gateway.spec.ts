import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { ChatsGateway, extractHandshakeToken } from './chats.gateway';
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
    it('refuses messages before the handshake check completes', async () => {
      const result = await gateway.handleMessage(makeClient(), 'hello');

      expect(result).toEqual({ success: false, error: 'Not authenticated' });
      expect(mockChatsService.saveMessage).not.toHaveBeenCalled();
    });
  });
});
