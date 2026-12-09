<p align="center">
  <a href="" target="blank"><img src="https://pixhive.s3.us-east-2.amazonaws.com/images/live-chat.png" width="120" alt="Nest Logo" /></a>
</p>


  <p align="center">A Chat based Order Management API</p>

---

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

### Interacting with the websocket:
- Connection is only available via Socket.IO, at path `/api/v1/chat`.
- Create an admin and a normal user account, and sign in to get each one's `accessToken`.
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

Any failure (invalid payload, rate limit, no access) is acked as `{ success: false, error }`. Each socket may send at most 10 messages per 10 seconds.

The server emits `chatHistory` on join with the latest 50 messages (`{ messages, hasMore, nextBefore }`, messages oldest first), `message` for each new message, and `chatClosed` before disconnecting everyone when the chat closes. To load older messages, send `loadHistory` with `before: nextBefore` until `hasMore` is false. `GET /api/v1/chatrooms/:id/messages?before=&limit=` pages the same way over REST, for the order's owner and admins.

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

This starts two instances of the built image (`api-a` on :3001, `api-b` on :3002) behind nginx on http://localhost:8080. nginx uses `ip_hash` because Socket.IO starts with HTTP long-polling, and every request of a polling session must reach the same instance. To see messages cross instances from one machine, point one client at :3001 and the other at :3002.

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

## Breaking changes

Changes from the December 2026 hardening work that existing clients must adapt to:

- **WebSocket authentication.** The handshake now requires an access token in `auth.token` (or an `Authorization: Bearer` header). The `uid` query parameter is ignored. Admins can only join rooms they are assigned to.
- **Closing a chat.** Only the admin assigned to the room can close it, over the socket (`closeChat`) or `PATCH /api/v1/chatrooms/:id/status`. Other admins get `403`. Closing over REST now also moves the order to `PROCESSING`, as the socket close always did. Closing a room that is already closed returns success and changes nothing; the REST route used to return `400`.
- **Order status changes.** `PATCH /api/v1/orders/:id` rejects `status` with `400`, and ignores a client-supplied `id` (as does order creation). `PATCH /api/v1/orders/:id/status` accepts only `COMPLETED`; any other value gets `400`, because `REVIEW → PROCESSING` happens only when the assigned admin closes the chat. An order that is not `PROCESSING` with a `CLOSED` chat gets `409 Conflict` (was `403`), with `currentStatus` in the body.
- **Deleting orders.** Deleting a `REVIEW` order now works and also removes its chat room and messages; before, it always failed. Deleting an order past `REVIEW` returns `409` (was `403`).
- **Socket payloads.** `message` now takes `{ content }` and `closeChat` takes `{ closingSummary }` instead of a bare string. Failures are always acked as `{ success: false, error }`, and unexpected server errors are reported as `Internal server error` instead of the raw error text.
- **Unassigned rooms.** `chatRoom.adminId` can now be `null`, when no admin existed at order creation. Order creation no longer fails with `403` when there are no admins.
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

