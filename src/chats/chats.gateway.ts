import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { ChatRoomRef, ChatsService, CloseChatResult } from './chats.service';
import { WsException } from '@nestjs/websockets';
import { AccessTokenService } from '../auth/access-token.service';
import { AuthUser } from '../auth/jwt-payload';

interface ChatSession {
  user: AuthUser;
  orderId: string;
}

type ChatSocket = Socket & { data: Partial<ChatSession> };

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
export class ChatsGateway implements OnGatewayConnection {
  @WebSocketServer()
  server: Server;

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

      const history = await this.chatsService.getChatHistory(orderId);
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

  @SubscribeMessage('message')
  async handleMessage(
    @ConnectedSocket() client: ChatSocket,
    @MessageBody() content: string,
  ) {
    try {
      const { user, orderId } = this.session(client);

      if (!content?.trim()) {
        throw new WsException('Message content cannot be empty');
      }

      const message = await this.chatsService.saveMessage(
        user.id,
        orderId,
        content,
      );

      this.server.to(roomName(orderId)).emit('message', message);

      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  @SubscribeMessage('closeChat')
  async handleCloseChat(
    @ConnectedSocket() client: ChatSocket,
    @MessageBody() closingSummary: string,
  ) {
    try {
      const { user, orderId } = this.session(client);

      if (!closingSummary?.trim()) {
        throw new WsException('Closing summary cannot be empty');
      }

      await this.closeChat({ orderId }, user.id, closingSummary);

      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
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
