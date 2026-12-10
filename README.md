<p align="center">
  <a href="" target="blank"><img src="https://pixhive.s3.us-east-2.amazonaws.com/images/live-chat.png" width="120" alt="Nest Logo" /></a>
</p>


  <p align="center">A Chat based Order Management API</p>

<p align="center">
  <a href="https://github.com/stenwire/chat-based-order-management-API/actions/workflows/ci.yml"><img src="https://github.com/stenwire/chat-based-order-management-API/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
</p>

A customer places an order, which opens a real-time chat with an admin. When the admin closes the chat with a summary, the order moves to `PROCESSING`; the admin then marks it `COMPLETED`. Every change is published as a domain event to RabbitMQ, and the chat works across several API instances.

Built with NestJS, TypeScript, Prisma, PostgreSQL, Socket.IO, Redis and RabbitMQ.

---

## Architecture

```mermaid
flowchart LR
    customer["Customer"]
    admin["Admin"]
    proxy["nginx load balancer<br/>(scale profile)"]

    subgraph api["API instances (one or more, identical)"]
        rest["REST controllers<br/>auth, orders, chatrooms"]
        gateway["Socket.IO chat gateway"]
        publisher["Outbox publisher<br/>polls every second"]
        consumer["Audit consumer"]
    end

    postgres[("PostgreSQL<br/>orders, chat rooms, messages,<br/>status history, outbox, audit log")]
    redis[("Redis<br/>Socket.IO pub/sub")]

    subgraph rabbit["RabbitMQ"]
        exchange{{"orders<br/>topic exchange"}}
        auditQueue[["orders.audit<br/>quorum queue"]]
        dlq[["orders.audit.dlq"]]
    end

    customer -- "HTTP + WebSocket" --> proxy
    admin -- "HTTP + WebSocket" --> proxy
    proxy --> rest
    proxy --> gateway
    rest -- "state change and outbox row<br/>in one transaction" --> postgres
    gateway -- "messages, chat close" --> postgres
    gateway <-->|"room broadcasts"| redis
    publisher -- "claims due rows<br/>FOR UPDATE SKIP LOCKED" --> postgres
    publisher -- "publish with confirms" --> exchange
    exchange -- "all routing keys" --> auditQueue
    auditQueue --> consumer
    auditQueue -. "after 5 failed deliveries" .-> dlq
    consumer -- "insert by event ID,<br/>skip duplicates" --> postgres
```

Every instance runs the same code. Postgres is the source of truth; Redis only relays Socket.IO room traffic between instances; RabbitMQ carries domain events to consumers. Without `REDIS_URL` the API runs as a single instance with in-memory Socket.IO rooms.

## Order lifecycle

```mermaid
sequenceDiagram
    autonumber
    actor C as Customer
    actor A as Admin
    participant API as API
    participant DB as PostgreSQL
    participant P as Outbox publisher
    participant MQ as RabbitMQ
    participant AU as Audit consumer

    C->>API: POST /orders
    API->>DB: one transaction: order (REVIEW), chat room for the<br/>least-loaded admin, history row, outbox OrderCreated
    API-->>C: 201 order

    C->>API: connect to /chat with access token and order ID
    A->>API: connect to /chat with access token and order ID
    API->>DB: owner or assigned admin? load the latest 50 messages
    API-->>C: chatHistory
    API-->>A: chatHistory
    C->>API: message with content and clientMessageId
    API->>DB: insert message (unique per room and clientMessageId)
    API-->>A: message, relayed through Redis to every instance
    API-->>C: ack with the stored message

    A->>API: closeChat with closing summary
    API->>DB: one transaction: room OPEN to CLOSED, order REVIEW to<br/>PROCESSING (conditional), history row, outbox ChatClosed
    API-->>A: ack
    API-->>C: chatClosed, then everyone in the room is disconnected

    A->>API: PATCH /orders/:id/status with COMPLETED
    API->>DB: one transaction: order PROCESSING to COMPLETED only if<br/>the chat is CLOSED (conditional), history row, outbox OrderCompleted
    API-->>A: 200 order (a concurrent duplicate request gets 409)

    loop every second, on every instance
        P->>DB: claim due rows, oldest unpublished event per order
        P->>MQ: publish order.created, chat.closed, order.completed
        MQ-->>P: confirm
        P->>DB: mark published (on failure: retry with backoff)
    end
    MQ->>AU: deliver from orders.audit
    AU->>DB: insert AuditLog row by event ID (duplicates ignored)
    AU-->>MQ: ack
```

## Design decisions and trade-offs

**Transactional outbox instead of publishing directly.** Publishing from the request handler is a dual write: if the broker is down after the database commits, the event is lost; if it is published before the commit, consumers can hear about a change that then rolls back. Writing the event to `OutboxEvent` in the same transaction as the change makes the two atomic, and a background publisher sends it later. The cost is up to about a second of latency, one more table, and at-least-once delivery: a crash between the broker's confirm and marking the row published sends that event twice.

**Conditional updates instead of locks.** Each status change is a single `UPDATE ... WHERE id = $1 AND status = <expected>` (plus the chat-must-be-closed condition for completion). Postgres serializes concurrent updates to the row, so exactly one request matches; the others update zero rows, re-read the current status and get `409 Conflict`. This needs no `SELECT ... FOR UPDATE` held across application code, no lock ordering to get right, and no stricter isolation level. The same pattern guards closing a chat, claiming a room and deleting an order. The trade-off is that losers see a 409 and must re-read, and invariants that span many rows are not covered: two orders created at the same moment can both go to the same admin.

**Idempotent consumers and idempotent sends.** Exactly-once delivery across a database and a broker is not achievable without distributed transactions, so the system accepts at-least-once and makes the receiving side idempotent. The audit consumer keys `AuditLog` by event ID and inserts with `ON CONFLICT DO NOTHING`; a chat message is unique per room and `clientMessageId`, so a client can resend after a lost ack without creating a duplicate.

**Event ordering.** The publisher only sends the oldest unpublished event of each order, so a failing `OrderCreated` holds back that order's `ChatClosed` but not other orders' events.

**Deliberately left out:**
- The audit consumer runs inside the API process rather than as its own deployment, and failed deliveries are retried immediately up to the quorum queue's limit, without delay queues.
- Published outbox rows are never deleted; a retention job would be needed in production.
- Events have no schema versioning.
- The message rate limit is per socket, so reconnecting resets it; a per-user limit needs a shared counter in Redis.


## Requirement:
- Node & NPM
- Docker (optional)

---

## Project setup

```bash
$ git clone <repo_link>
```
```bash
$ cd into directory
```
```bash
$ create an `.env` file and copy the content of `.env.example` to the file.
```
```bash
$ update the content of the new `.env` as needed.
```

### How to start the app with Docker(recommended):

> #### Run the Make command below to build docker container and setup project:
```bash
$ make docker-build
```
```bash
$ make install
```
```bash
$ make docker-up
```
Or, from a clean clone with a `.env` in place, `docker compose up --build` starts Postgres, RabbitMQ, Redis and the API, applying database migrations on startup.

### How to start the app the native style(not recommended):
> #### Create a Postgres DB and update the Database URL in the env file
> Or check how to easily setup SQLite DB here: [click here](https://docs.nestjs.com/recipes/prisma)
```bash
$ npm install
```
```bash
$ npm run start:dev
```

> #### If you got everything right, you should be able to access the API docs here: http://localhost:3000/api/v1/docs

> #### If you got everything right, you should be able to access the web socket here: http://localhost:3000/api/v1/chat

### Admin accounts
`POST /api/v1/auth/signup` only creates `USER` accounts; asking for `"role": "ADMIN"` returns `400`. Create admins on the server instead:

```bash
make create-admin email=boss@example.com name="Boss" password=<at least 8 characters>
```

If the email already belongs to a user, they are promoted to admin and keep their password (`name` and `password` can be left out); they must sign in again to get a token with the admin role. Running it for an existing admin changes nothing. Without Docker, run `ADMIN_EMAIL=... ADMIN_NAME=... ADMIN_PASSWORD=... npm run create-admin`; in a container built from `dist`, run `node dist/cli/create-admin.js` with the same variables. Note that a password passed on the command line stays in your shell history.

### Interacting with the websocket:
- Connection is only available via Socket.IO, at path `/api/v1/chat`.
- Create an admin with `make create-admin` (see [Admin accounts](#admin-accounts)) and sign up a normal user, then sign in to get each one's `accessToken`.
- Create an order as the user. This also creates its chat room and assigns an admin.
- Connect with the access token and the order ID. The server takes your identity from the token; `oid` only selects the room.

```js
const socket = io('http://localhost:3000', {
  path: '/api/v1/chat',
  auth: { token: '<accessToken>' }, // or an `Authorization: Bearer <accessToken>` header
  query: { oid: '<order_id>' },
});
```

Only the order's owner and the room's assigned admin can join. A missing, invalid or expired token, or any other user, receives an `error` event and is disconnected.

| Client event | Payload | Ack |
| --- | --- | --- |
| `message` | `{ content, clientMessageId }`: content trimmed, 1 to 2,000 characters; `clientMessageId` 1 to 64 letters, digits, `-` or `_` (e.g. `crypto.randomUUID()`) | `{ success: true, message, duplicate }` |
| `loadHistory` | `{ before?, limit? }`: `before` is a message ID, `limit` 1 to 50 (default 50) | `{ success: true, messages, hasMore, nextBefore }` |
| `closeChat` | `{ closingSummary }`, trimmed, 1 to 1,000 characters (assigned admin only) | `{ success: true }` |
| `reauthenticate` | `{ token }`: a fresh access token for the same user | `{ success: true, expiresAt }` |

Any failure (invalid payload, rate limit, no access) is acked as `{ success: false, error }`. Each socket may send at most 10 messages per 10 seconds.

The server emits `chatHistory` on join with the latest 50 messages (`{ messages, hasMore, nextBefore }`, messages oldest first), `message` for each new message, and `chatClosed` before disconnecting everyone when the chat closes. To load older messages, send `loadHistory` with `before: nextBefore` until `hasMore` is false. `GET /api/v1/chatrooms/:id/messages?before=&limit=` pages the same way over REST, for the order's owner and admins.

A socket's session ends when its access token expires: the server emits `error` with `Access token expired` and disconnects it. To stay connected, refresh the token over REST before then and send it with `reauthenticate`; the session then lasts until the new token expires. A token for a different user is refused and the current session is kept.

Sending is safe to retry: if an ack does not arrive, resend with the same `clientMessageId`. The server stores the message once (the ID is unique per chat room), acks the resend with the stored message and `duplicate: true`, and does not broadcast it again.

### Admin assignment
Each new order's chat room goes to the admin with the fewest `OPEN` rooms; ties go to the smallest admin ID. If no admin exists, the order is still created and its room has `adminId: null`. An admin takes an unassigned room with `POST /api/v1/chatrooms/:id/claim`. Claiming a room you already hold is a no-op, and a room held by another admin returns `409`.

### Order status history
Every status change is stored in `OrderStatusHistory` (from, to, who made it, when), written in the same transaction as the change, plus one entry for the order's creation. `GET /api/v1/orders/:id/history` returns it oldest first, to the order's owner and to admins.

### Running more than one instance
Socket.IO uses the Redis adapter whenever `REDIS_URL` is set (docker-compose sets it), so a message, a `chatClosed` notice or a disconnect reaches clients on every instance, not only the one that handled the request. The outbox publisher is already safe to run on every instance.

```bash
$ make docker-scale-up   # docker-compose --profile scale up --build
```

This starts two instances of the built image (`api-a` on :3001, `api-b` on :3002) behind nginx on http://localhost:8080. nginx uses `ip_hash` because Socket.IO starts with HTTP long-polling, and every request of a polling session must reach the same instance. To see messages cross instances from one machine, point one client at :3001 and the other at :3002; with `chat.html`, set the Server URL field or open `chat.html?server=http://localhost:3001` in one window and `chat.html?server=http://localhost:3002` in the other.

### Domain events
State changes publish domain events to RabbitMQ through a transactional outbox:

1. `OrderCreated`, `ChatClosed` and `OrderCompleted` are inserted into the `OutboxEvent` table in the same transaction as the change they describe, so an event exists if and only if the change committed.
2. `OutboxPublisher` polls unpublished rows every second (`FOR UPDATE SKIP LOCKED`, so several API instances can run it), publishes them with publisher confirms to the `orders` topic exchange (`order.created`, `chat.closed`, `order.completed`), and marks them published. A failed publish is retried with exponential backoff up to one minute. Events for the same order are always published in order.
3. `AuditConsumer` reads the `orders.audit` queue and writes each event to `AuditLog`, keyed by event ID, so a redelivered event is recorded once. A message that fails 5 times, or cannot be parsed, goes to the `orders.audit.dlq` dead-letter queue.

Delivery is at least once: a crash after RabbitMQ confirms but before the row is marked published sends that event again, which the consumer absorbs. The RabbitMQ management UI is at http://localhost:15672 (guest/guest).

### Screenshot of HTML file:
<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://pixhive.s3.us-east-2.amazonaws.com/images/Screenshot%202024-12-31%20202151.png" width=auto alt="Scrennshot of web page" /></a>
</p>

> ### Run the Make commands below to run test:
```bash
$ make run-test # unit tests
```
```bash
$ make run-e2e-test # e2e tests
```
The e2e tests use their own database (your database name plus `_test`, migrated automatically) and their own RabbitMQ virtual host (`orders_test`), so they never touch development data.

> ⚠️ Find other Make commands in the Makefile located in the root directory

---

## Changelog

### December 2026 hardening

- The WebSocket handshake requires an access token; only the order's owner and the room's assigned admin can join.
- Only the assigned admin can close a chat, over the socket or REST. Closing is idempotent and moves the order to `PROCESSING` in the same transaction.
- One order state machine, enforced with conditional writes: concurrent transitions get `409`, and the general order update can no longer change status. Deleting orders in `REVIEW` works again.
- Socket messages and closing summaries are validated, trimmed and length-capped, messages are rate-limited per socket, and every socket error is returned in the ack.
- New chats go to the admin with the fewest open chats. Orders can be created when no admin exists, and admins claim unassigned chats.
- `OrderCreated`, `ChatClosed` and `OrderCompleted` are published to RabbitMQ through a transactional outbox, with an idempotent audit consumer and a dead-letter queue.
- Order status history is recorded and exposed at `GET /orders/:id/history`.
- Socket.IO uses Redis to work across instances, with a Compose profile that runs two instances behind nginx.
- Message sends are idempotent through `clientMessageId`, and chat history is paginated.
- `GET /chatrooms/:id` is limited to the room's customer and admins.
- `POST /auth/logout` requires an access token and works; it used to fail with `500`.
- `POST /auth/refresh` is authenticated by the refresh token in the body alone, so it works after the access token expires; after logout it returns `401` instead of `500`.
- Refresh token rotation works: only the most recently issued refresh token is accepted. Before, bcrypt compared only the first 72 bytes, which all of a user's refresh tokens share, so any unexpired old token still worked.
- Chat sockets disconnect when their access token expires, unless the client sends a fresh one with `reauthenticate`.
- Access tokens last 15 minutes, the configured `jwt.accessExpiresIn`, instead of a hard-coded 2 hours. Refresh tokens also read their lifetime from config (`jwt.refreshExpiresIn`, 7 days).
- Sign-up only creates `USER` accounts; admins are created or promoted with `make create-admin`.
- CI runs lint, build, unit and e2e tests. The e2e tests use their own database and RabbitMQ vhost, and the API applies migrations on startup.

### Breaking changes

Changes that existing clients must adapt to:

- **WebSocket authentication.** The handshake now requires an access token in `auth.token` (or an `Authorization: Bearer` header). The `uid` query parameter is ignored. Admins can only join rooms they are assigned to.
- **Closing a chat.** Only the admin assigned to the room can close it, over the socket (`closeChat`) or `PATCH /api/v1/chatrooms/:id/status`. Other admins get `403`. Closing over REST now also moves the order to `PROCESSING`, as the socket close always did. Closing a room that is already closed returns success and changes nothing; the REST route used to return `400`.
- **Order status changes.** `PATCH /api/v1/orders/:id` rejects `status` with `400`, and ignores a client-supplied `id` (as does order creation). `PATCH /api/v1/orders/:id/status` accepts only `COMPLETED`; any other value gets `400`, because `REVIEW → PROCESSING` happens only when the assigned admin closes the chat. An order that is not `PROCESSING` with a `CLOSED` chat gets `409 Conflict` (was `403`), with `currentStatus` in the body.
- **Deleting orders.** Deleting a `REVIEW` order now works and also removes its chat room and messages; before, it always failed. Deleting an order past `REVIEW` returns `409` (was `403`).
- **Socket payloads.** `message` now takes `{ content }` and `closeChat` takes `{ closingSummary }` instead of a bare string. Failures are always acked as `{ success: false, error }`, and unexpected server errors are reported as `Internal server error` instead of the raw error text.
- **Unassigned rooms.** `chatRoom.adminId` can now be `null`, when no admin existed at order creation. Order creation no longer fails with `403` when there are no admins.
- **Reading a chat room.** `GET /api/v1/chatrooms/:id` returns `403` unless the caller is the room's customer or an admin; before, any signed-in user could read any room and its messages.
- **Socket sessions expire.** A connected socket is disconnected, after an `error` event with `Access token expired`, when the token it connected with expires (15 minutes). Clients that stay connected longer must send a fresh token with `reauthenticate`, or reconnect.
- **Admins can't sign up.** `POST /auth/signup` with `"role": "ADMIN"` returns `400`; before, anyone could register as an admin. `role` is now optional and may only be `USER`. Create admins with `make create-admin`.
- **Shorter access tokens.** Access tokens from sign-in and refresh expire after 15 minutes instead of 2 hours; clients must refresh more often.
- **Refresh tokens issued before this change stop working.** They were stored as bcrypt hashes and are now stored as SHA-256 hashes, so `/auth/refresh` returns `401` for them; users sign in again once.
- **Chat history and message IDs.** `message` requires a `clientMessageId`. `chatHistory` is now `{ messages, hasMore, nextBefore }` with only the latest 50 messages instead of a bare array of the whole history; use `loadHistory` or `GET /api/v1/chatrooms/:id/messages` for older ones.

## Why did I use Docker and Makefile
The combination of **Docker** and a **Makefile** is highly effective for local development because it simplifies and standardizes the development environment and workflows:

1. **Environment Consistency**:
   - Docker ensures that the development environment is the same across all developers' machines by using containerized setups.
   - This avoids "it works on my machine" problems caused by variations in local environments.

2. **Simplified Commands**:
   - A **Makefile** abstracts complex Docker commands into simple, easy-to-remember targets (e.g., `make build`, `make run`, `make test`).
   - Developers don't need to memorize or type long Docker commands.

3. **Automation**:
   - The Makefile can automate repetitive tasks like building images, starting containers, running tests, or cleaning up resources.

4. **Efficiency**:
   - It reduces the learning curve for new developers by providing a clear set of instructions and standardized commands.
   - Tasks are streamlined, improving productivity.

5. **Integration**:
   - Docker handles dependencies, services (like databases), and runtime environments.
   - The Makefile ties these together, ensuring smooth integration during local development.

By combining Docker for environment consistency and the Makefile for automation and simplicity, the combo creates a powerful and developer-friendly setup.

## Useful links:
- If you dont use Docker, you're missing out. Learn about docker here: [Docker Docs](https://www.linkedin.com/in/stephen-nwankwo-9876b4196/)
- Learn about Makefile here: [Makefile Docs](https://www.linkedin.com/in/stephen-nwankwo-9876b4196/)

## Stay in touch

- My LinkedIn - [LinkedIn](https://www.linkedin.com/in/stephen-nwankwo-9876b4196/)

