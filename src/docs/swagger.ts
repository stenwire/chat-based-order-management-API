import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { API_PREFIX } from '../app.setup';
import { MessageDto, MessagePageDto } from '../chats/dto/message.dto';
import { SendMessageDto } from '../chats/dto/send-message.dto';
import { CloseChatDto } from '../chats/dto/close-chat.dto';
import { ReauthenticateDto } from '../chats/dto/reauthenticate.dto';
import { HistoryQueryDto } from '../chats/dto/history-query.dto';
import {
  ChatClosedEventDto,
  ReauthenticateAckDto,
  SendMessageAckDto,
  SocketErrorDto,
  SocketFailureAckDto,
} from '../chats/dto/socket-events.dto';

export const DOCS_PATH = `${API_PREFIX}/docs`;

const DESCRIPTION = `
Customers place orders; each order opens a real-time chat with an admin. When the admin closes the chat with a summary, the order moves to \`PROCESSING\`, and the admin then marks it \`COMPLETED\`.

## Live demo
| What | Value |
| --- | --- |
| Swagger docs | https://orders.dubem.xyz/api/v1/docs |
| REST base | \`https://orders.dubem.xyz/api/v1\` |
| Socket.IO | \`https://orders.dubem.xyz\` with path \`/api/v1/chat\` |
| Demo admin | \`admin@orders.dubem.xyz\` / \`DemoAdmin2026\` |

## Authentication
- Sign up (customers only) or sign in to get an **access token** (15 minutes) and a **refresh token** (7 days).
- Send the access token as \`Authorization: Bearer <token>\`. In this page, press **Authorize** and paste it.
- Before it expires, exchange the refresh token at \`POST /auth/refresh\`. Each refresh replaces the refresh token; the old one stops working.
- Admins can't sign up. They are created on the server with \`make create-admin\`.

## Order lifecycle
| Status | How it is reached |
| --- | --- |
| \`REVIEW\` | The customer creates the order. A chat room opens, assigned to the admin with the fewest open chats. |
| \`PROCESSING\` | The assigned admin closes the chat with a summary (socket \`closeChat\` or \`PATCH /chatrooms/{id}/status\`). |
| \`COMPLETED\` | An admin calls \`PATCH /orders/{id}/status\`; only allowed once the chat is closed. |

A transition that is no longer possible, for example because another request got there first, returns \`409\` with the order's \`currentStatus\`. Orders can be deleted only while in \`REVIEW\`.

## Chat over Socket.IO
OpenAPI can't describe sockets, so the protocol is summarised here; payload schemas are listed under **Schemas** below.

Connect with Socket.IO to the server's origin, path \`/${API_PREFIX}/chat\`:

\`\`\`js
io('http://localhost:3000', {
  path: '/${API_PREFIX}/chat',
  auth: { token: '<accessToken>' },
  query: { oid: '<orderId>' },
});
\`\`\`

Only the order's customer and the room's assigned admin can join. The token decides who you are; \`oid\` only selects the room.

| Client event | Payload | Ack |
| --- | --- | --- |
| \`message\` | \`SendMessageDto\` | \`SendMessageAckDto\` |
| \`loadHistory\` | \`HistoryQueryDto\` (\`before\`, \`limit\`) | \`{ success: true }\` plus a \`MessagePageDto\` |
| \`closeChat\` | \`CloseChatDto\`: \`closingSummary\` trimmed, then 1 to 1,000 characters, as over REST (assigned admin only) | \`{ success: true }\` |
| \`reauthenticate\` | \`ReauthenticateDto\` | \`ReauthenticateAckDto\` |

Any failure is acked as \`SocketFailureAckDto\`. Each socket may send at most 10 messages per 10 seconds.

| Server event | Payload | When |
| --- | --- | --- |
| \`chatHistory\` | \`MessagePageDto\` | On joining: the latest 50 messages |
| \`message\` | \`MessageDto\` | Each new message in the room |
| \`chatClosed\` | \`ChatClosedEventDto\` | The chat was closed; everyone is then disconnected |
| \`error\` | \`SocketErrorDto\` | The connection was refused, or the access token expired; the socket is then disconnected |

## Response format
Every REST response, success or error, has the same shape, except the three token endpoints, \`POST /auth/signup\`, \`POST /auth/signin\` and \`POST /auth/refresh\`, which keep their original format (the tokens directly, and \`{ statusCode, message, error }\` on errors):

\`\`\`json
{ "status": "success", "message": "Order created", "data": { "id": "…" } }
\`\`\`

- \`status\` is \`success\`, \`failed\` for request errors (4xx), or \`error\` for server faults (5xx). The HTTP status code is unchanged.
- \`message\` says what happened.
- \`data\` holds the result. On errors it is \`null\` or holds details: \`{ "errors": [...] }\` with the failed rules when validation fails (\`message\` is then \`Validation failed\`), and \`{ "currentStatus": ... }\` on order conflicts.

The Socket.IO chat keeps its own ack and event formats, described above.
`;

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Chat-based Order Management API')
    .setDescription(DESCRIPTION)
    .setVersion('1.0')
    .addBearerAuth({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      description: 'The `accessToken` from sign-up, sign-in or refresh',
    })
    .addTag('auth', 'Sign-up, sign-in, token refresh and logout')
    .addTag('orders', 'Orders and their status history')
    .addTag('chatrooms', 'Chat rooms, their messages, closing and claiming')
    .build();

  return SwaggerModule.createDocument(app, config, {
    extraModels: [
      MessageDto,
      MessagePageDto,
      SendMessageDto,
      CloseChatDto,
      ReauthenticateDto,
      HistoryQueryDto,
      SendMessageAckDto,
      ReauthenticateAckDto,
      SocketFailureAckDto,
      ChatClosedEventDto,
      SocketErrorDto,
    ],
  });
}

// Serves the UI at /api/v1/docs and the JSON at /api/v1/docs-json.
export function setupSwagger(app: INestApplication) {
  SwaggerModule.setup(DOCS_PATH, app, buildOpenApiDocument(app), {
    customSiteTitle: 'Order Management API docs',
    swaggerOptions: {
      persistAuthorization: true,
      tagsSorter: 'alpha',
    },
  });
}
