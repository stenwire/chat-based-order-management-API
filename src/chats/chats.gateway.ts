import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { UseFilters, UsePipes, ValidationPipe } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { ChatRoomRef, ChatsService, CloseChatResult } from './chats.service';
import { WsException } from '@nestjs/websockets';
import { AccessTokenService } from '../auth/access-token.service';
import { AuthUser } from '../auth/jwt-payload';
import { SendMessageDto } from './dto/send-message.dto';
import { CloseChatDto } from './dto/close-chat.dto';
import { HistoryQueryDto } from './dto/history-query.dto';
import { SlidingWindowRateLimiter } from './rate-limiter';
import { WsAckExceptionFilter } from './ws-ack-exception.filter';

interface ChatSession {
  user: AuthUser;
  orderId: string;
}

type ChatSocket = Socket & {
  data: Partial<ChatSession> & { messageTimes?: number[] };
};

export const MESSAGE_RATE_LIMIT = { limit: 10, windowMs: 10_000 };

const roomName = (orderId: string) => `room:${orderId}`;

export function extractHandshakeToken(client: Socket): string | undefined {
  const fromAuth = client.handshake.auth?.token;
  const raw =
    typeof fromAuth === 'string' && fromAuth
      ? fromAuth
      : client.handshake.headers?.authorization;

  if (typeof raw !== 'string') {
    return undefined;
  }

  return raw.replace(/^Bearer\s+/i, '').trim() || undefined;
}

@WebSocketGateway({
  path: '/api/v1/chat',
  cors: true,
})
@UseFilters(new WsAckExceptionFilter())
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class ChatsGateway implements OnGatewayConnection {
  @WebSocketServer()
  server: Server;

  private readonly messageLimiter = new SlidingWindowRateLimiter(
    MESSAGE_RATE_LIMIT.limit,
    MESSAGE_RATE_LIMIT.windowMs,
  );

  constructor(
    private readonly chatsService: ChatsService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  async handleConnection(client: ChatSocket) {
    try {
      const token = extractHandshakeToken(client);
      if (!token) {
        throw new WsException('Missing access token');
      }

      const user = await this.accessTokens.verify(token);

      // `oid` only selects the room; identity always comes from the token.
      const { oid: orderId } = client.handshake.query;
      if (typeof orderId !== 'string' || !orderId) {
        throw new WsException('Missing order ID');
      }

      await this.chatsService.assertCanJoin(orderId, user.id);

      client.data.user = user;
      client.data.orderId = orderId;
      await client.join(roomName(orderId));

      // Latest page only; older pages via `loadHistory`.
      const history = await this.chatsService.getHistoryPage({ orderId });
      client.emit('chatHistory', history);
    } catch (error) {
      client.emit('error', { message: error.message });
      client.disconnect(true);
    }
  }

  // Messages can arrive while the async handshake check is still running.
  private session(client: ChatSocket): ChatSession {
    const { user, orderId } = client.data;
    if (!user || !orderId) {
      throw new WsException('Not authenticated');
    }
    return { user, orderId };
  }

  // Errors from the pipe or the handler are acked by WsAckExceptionFilter.
  @SubscribeMessage('message')
  async handleMessage(
    @ConnectedSocket() client: ChatSocket,
    @MessageBody() { content, clientMessageId }: SendMessageDto,
  ) {
    const { user, orderId } = this.session(client);

    client.data.messageTimes ??= [];
    if (!this.messageLimiter.tryConsume(client.data.messageTimes)) {
      throw new WsException(
        `Rate limit exceeded: at most ${MESSAGE_RATE_LIMIT.limit} messages per ${MESSAGE_RATE_LIMIT.windowMs / 1000} seconds`,
      );
    }

    const { message, created } = await this.chatsService.saveMessage(
      user.id,
      orderId,
      content,
      clientMessageId,
    );

    // A resend was already broadcast when it was first stored.
    if (created) {
      this.server.to(roomName(orderId)).emit('message', message);
    }

    return { success: true, message, duplicate: !created };
  }

  @SubscribeMessage('loadHistory')
  async handleLoadHistory(
    @ConnectedSocket() client: ChatSocket,
    @MessageBody() query: HistoryQueryDto,
  ) {
    const { orderId } = this.session(client);
    const page = await this.chatsService.getHistoryPage({ orderId }, query);
    return { success: true, ...page };
  }

  @SubscribeMessage('closeChat')
  async handleCloseChat(
    @ConnectedSocket() client: ChatSocket,
    @MessageBody() { closingSummary }: CloseChatDto,
  ) {
    const { user, orderId } = this.session(client);

    await this.closeChat({ orderId }, user.id, closingSummary);

    return { success: true };
  }

  // Shared by the socket event and the REST close endpoint.
  async closeChat(
    ref: ChatRoomRef,
    adminId: string,
    closingSummary: string,
  ): Promise<CloseChatResult> {
    const result = await this.chatsService.closeChat(
      ref,
      adminId,
      closingSummary,
    );

    if (result.changed) {
      const { orderId } = result.chatRoom;
      this.server.to(roomName(orderId)).emit('chatClosed', {
        orderId,
        closingSummary: result.chatRoom.closingSummary,
      });
      // Deferred so the closing admin's ack is sent before its socket drops.
      setImmediate(() =>
        this.server.in(roomName(orderId)).disconnectSockets(true),
      );
    }

    return result;
  }
}
