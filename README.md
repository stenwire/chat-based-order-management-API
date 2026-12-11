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

## Live demo

| What | Value |
| --- | --- |
| Swagger docs | https://orders.dubem.xyz/api/v1/docs |
| REST base | `https://orders.dubem.xyz/api/v1` |
| Socket.IO | `https://orders.dubem.xyz` with path `/api/v1/chat` |
| Demo admin | `admin@orders.dubem.xyz` / `DemoAdmin2026` |

## API docs (Swagger)

With the app running (see [Project setup](#project-setup)):

| What | URL |
| --- | --- |
| Interactive docs (Swagger UI) | http://localhost:3000/api/v1/docs |
| OpenAPI document (JSON) | http://localhost:3000/api/v1/docs-json |

The docs cover:
- every endpoint, with its access rules, request body, response, and the errors it can return
- how authentication works and the order lifecycle
- the WebSocket chat protocol, with its events and payload schemas under **Schemas**

To call protected endpoints from the page, sign up or sign in with **Try it out**, press **Authorize**, and paste the `accessToken`. The token is kept across page reloads.

The JSON document can be imported into Postman, Insomnia or a client generator. An e2e test fails if an endpoint loses its description, response schema, error responses or token requirement.

## Response format

Every REST response, success or error, has the same three fields. The HTTP status code is unchanged. The exceptions are the three token endpoints, `POST /api/v1/auth/signup`, `/auth/signin` and `/auth/refresh`, which keep their original format for existing clients: they return `{ "accessToken", "refreshToken" }` directly, and errors as `{ "statusCode", "message", "error" }`.

```json
{ "status": "success", "message": "Order created", "data": { "id": "3f2b1c9e-…", "status": "REVIEW" } }
```

| Field | Meaning |
| --- | --- |
| `status` | `success`; `failed` for request errors (4xx); `error` for server faults (5xx) |
| `message` | What happened, e.g. `Order created`, `Order 3f2b… not found` |
| `data` | The result: an object, a list, or `null` when there is nothing to return, as for logout |

On errors, `data` is `null` or holds details:

```json
{ "status": "failed", "message": "Validation failed", "data": { "errors": ["quantity must not be less than 1"] } }
{ "status": "failed", "message": "Only orders in REVIEW can be deleted", "data": { "currentStatus": "COMPLETED" } }
{ "status": "failed", "message": "Unauthorized", "data": null }
```

Server faults return `{ "status": "error", "message": "Internal server error", "data": null }` and never expose internal details. The Socket.IO chat keeps its own ack and event formats (see [Interacting with the websocket](#interacting-with-the-websocket)).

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

See [API docs (Swagger)](#api-docs-swagger) for what they cover and how to call protected endpoints from the page.

> #### If you got everything right, you should be able to access the web socket here: http://localhost:3000/api/v1/chat

### Admin accounts
`POST /api/v1/auth/signup` only creates `USER` accounts; asking for `"role": "ADMIN"` returns `400`. Create admins on the server instead:

```bash
make create-admin email=boss@example.com name="Boss" password=<at least 8 characters>
```

If the email already belongs to a user, they are promoted to admin and keep their password (`name` and `password` can be left out); they must sign in again to get a token with the admin role. Running it for an existing admin changes nothing. Without Docker, run `ADMIN_EMAIL=... ADMIN_NAME=... ADMIN_PASSWORD=... npm run create-admin`; in a container built from `dist`, run `node dist/cli/create-admin.js` with the same variables. Note that a password passed on the command line stays in your shell history.

### Interacting with the websocket:
- Connection is only available via Socket.IO, at path `/api/v1/chat`.
- For a full walkthrough of every feature, see [Testing every feature by hand](#testing-every-feature-by-hand).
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

## Testing every feature by hand

These steps exercise every feature against the Docker stack. Start it with `make docker-up` (API on http://localhost:3000) and run the commands from the repository root in a terminal with `curl` and `jq`. Each run uses new email addresses, so you can repeat it. Any REST step can also be done in Swagger at http://localhost:3000/api/v1/docs.

Every REST response except sign-up, sign-in and refresh has the form `{ "status", "message", "data" }` (see [Response format](#response-format)), so the commands below read results from `.data`, and the tokens directly.

### 1. Accounts and tokens

Set up helpers, two customers and two admins. Admins can't sign up through the API, so they are created with `make create-admin`:

```bash
BASE=http://localhost:3000/api/v1
J='Content-Type: application/json'
RUN=$RANDOM
status() { curl -s -o /dev/null -w '%{http_code}\n' "$@"; }
signup() { curl -s -X POST $BASE/auth/signup -H "$J" -d "{\"email\":\"$1-$RUN@example.com\",\"password\":\"password123\",\"name\":\"$1\"}"; }
signin() { curl -s -X POST $BASE/auth/signin -H "$J" -d "{\"email\":\"$1-$RUN@example.com\",\"password\":\"password123\"}"; }

CUST=$(signup customer); CT=$(echo "$CUST" | jq -r .accessToken)
ST=$(signup stranger | jq -r .accessToken)
make create-admin email=admin1-$RUN@example.com name=Admin1 password=password123
make create-admin email=admin2-$RUN@example.com name=Admin2 password=password123
A1=$(signin admin1 | jq -r .accessToken); A2=$(signin admin2 | jq -r .accessToken)
```

| Check | Command | Expected |
| --- | --- | --- |
| Sign-up can't create an admin | `curl -s -X POST $BASE/auth/signup -H "$J" -d "{\"email\":\"x-$RUN@example.com\",\"password\":\"password123\",\"name\":\"X\",\"role\":\"ADMIN\"}" \| jq -c .` | `{"message":["Only USER accounts can sign up; …"],"error":"Bad Request","statusCode":400}` |
| Current user | `curl -s $BASE/auth/me -H "Authorization: Bearer $CT" \| jq -c .` | `{"status":"success","message":"Current user retrieved","data":{…,"role":"USER",…}}` |
| Access tokens last 15 minutes | `echo $CT \| jq -R 'split(".")[1] \| gsub("-";"+") \| gsub("_";"/") \| @base64d \| fromjson \| .exp - .iat'` | `900` |
| Refresh needs only the refresh token | `R1=$(echo "$CUST" \| jq -r .refreshToken); NEW=$(curl -s -X POST $BASE/auth/refresh -H "$J" -d "{\"refreshToken\":\"$R1\"}"); echo "$NEW" \| jq -c keys` | `["accessToken","refreshToken"]` |
| A used refresh token is rejected | `status -X POST $BASE/auth/refresh -H "$J" -d "{\"refreshToken\":\"$R1\"}"` | `401` |
| An access token is not a refresh token | `status -X POST $BASE/auth/refresh -H "$J" -d "{\"refreshToken\":\"$CT\"}"` | `401` |
| Logout needs a token | `status -X POST $BASE/auth/logout` | `401` |
| Logout revokes the refresh token | `status -X POST $BASE/auth/logout -H "Authorization: Bearer $CT"`, then refresh with `$(echo "$NEW" \| jq -r .refreshToken)` | `200`, then `401` |
| Promote an existing user | `make create-admin email=stranger-$RUN@example.com` | `Promoted …`; the user must sign in again to act as admin |

Run the promotion check last or skip it, since the stranger is used as a non-admin below. The customer's access token keeps working after logout until it expires.

### 2. Orders and admin assignment

```bash
O1=$(curl -s -X POST $BASE/orders -H "Authorization: Bearer $CT" -H "$J" -d '{"description":"Desk","specifications":{"size":"L"},"quantity":1}' | jq -r .data.id)
O2=$(curl -s -X POST $BASE/orders -H "Authorization: Bearer $CT" -H "$J" -d '{"description":"Chair","specifications":{"size":"M"},"quantity":2}' | jq -r .data.id)
room() { curl -s $BASE/chatrooms/order/$1 -H "Authorization: Bearer $CT"; }
RID=$(room $O1 | jq -r .data.id)
A1_ID=$(curl -s $BASE/auth/me -H "Authorization: Bearer $A1" | jq -r .data.id)
[ "$(room $O1 | jq -r .data.adminId)" = "$A1_ID" ] && { AT=$A1; OT=$A2; } || { AT=$A2; OT=$A1; }   # assigned / other admin
room $O1 | jq -c '.data | {status, adminId}'; room $O2 | jq -c '.data | {status, adminId}'
```

New orders start in `REVIEW`, and each chat room goes to the admin with the fewest open chats. On a database with no other admins, `O1` and `O2` go to different admins. If your database has older admins with fewer open chats, the orders go to them instead; sign in as one of those admins for the admin steps.

| Check | Command | Expected |
| --- | --- | --- |
| Customers see only their own orders | `curl -s $BASE/orders -H "Authorization: Bearer $ST" \| jq '.data \| length'` | `0` |
| Admins see all orders | `curl -s $BASE/orders -H "Authorization: Bearer $AT" \| jq '.data \| length'` | `2` or more |
| Status can't be set through the general update | `status -X PATCH $BASE/orders/$O1 -H "Authorization: Bearer $CT" -H "$J" -d '{"status":"COMPLETED"}'` | `400` |
| An order can't complete before its chat closes | `curl -s -X PATCH $BASE/orders/$O1/status -H "Authorization: Bearer $AT" -H "$J" -d '{"status":"COMPLETED"}' \| jq -c '{status, currentStatus: .data.currentStatus}'` | `{"status":"failed","currentStatus":"REVIEW"}` (HTTP `409`) |
| Only `COMPLETED` can be set | `status -X PATCH $BASE/orders/$O1/status -H "Authorization: Bearer $AT" -H "$J" -d '{"status":"PROCESSING"}'` | `400` |
| A `REVIEW` order can be deleted | `O3=$(curl -s -X POST $BASE/orders -H "Authorization: Bearer $CT" -H "$J" -d '{"description":"Lamp","specifications":{},"quantity":1}' \| jq -r .data.id); status -X DELETE $BASE/orders/$O3 -H "Authorization: Bearer $CT"` | `200` |
| Status history | `curl -s $BASE/orders/$O1/history -H "Authorization: Bearer $CT" \| jq -c '.data[] \| {from, to}'` | `{"from":null,"to":"REVIEW"}` |

### 3. Chat rooms over REST

| Check | Command | Expected |
| --- | --- | --- |
| Admins list all rooms | `status $BASE/chatrooms -H "Authorization: Bearer $AT"` | `200` |
| Customers can't list all rooms | `status $BASE/chatrooms -H "Authorization: Bearer $CT"` | `403` |
| The room's customer can read it | `status $BASE/chatrooms/$RID -H "Authorization: Bearer $CT"` | `200` |
| Other customers can't | `status $BASE/chatrooms/$RID -H "Authorization: Bearer $ST"` | `403` |
| The assigned admin claiming their own room changes nothing | `status -X POST $BASE/chatrooms/$RID/claim -H "Authorization: Bearer $AT"` | `200` |
| Another admin can't take an assigned room | `status -X POST $BASE/chatrooms/$RID/claim -H "Authorization: Bearer $OT"` | `409` |

Claiming an unassigned room only applies to orders created while no admin existed; the e2e tests cover it.

### 4. Live chat with `chat.html`

Open `chat.html` in two browser windows. Print the values to paste with `echo $CT; echo $AT; echo $ST; echo $O1`. The Server URL field defaults to http://localhost:3000.

1. **Access control.** Connecting to `O1` with the stranger's token (`$ST`) or the other admin's (`$OT`) shows "Access denied" and disconnects. A made-up token shows "Invalid or expired access token".
2. **Join.** Connect the customer (`$CT`) in one window and the assigned admin (`$AT`) in the other, both to `O1`. Each loads the chat history, and the status shows when the session expires.
3. **Messages.** Messages appear in both windows. An empty or whitespace-only message is rejected, and the 11th message within 10 seconds gets a rate-limit error.
4. **Older messages.** After more than 50 messages, reconnect and press **Load older messages**. Over REST: `curl -s "$BASE/chatrooms/$RID/messages?limit=2" -H "Authorization: Bearer $CT" | jq -c '.data | {hasMore, nextBefore}'`, then repeat with `&before=<nextBefore>`.
5. **Reauthenticate.** Get a fresh token with `signin customer | jq -r .accessToken`, paste it into the customer's window and press **Reauthenticate**: the chat shows "Session extended until …". Pasting another user's token is refused, and the session carries on.
6. **Expiry.** A window left connected warns at 14 minutes and is disconnected with "Access token expired" at 15.
7. **Closing.** Check who may close the chat and what summary is accepted, then close it:
   - The other admin can't close it: `status -X PATCH $BASE/chatrooms/$RID/status -H "Authorization: Bearer $OT" -H "$J" -d '{"closingSummary":"x"}'` gives `403`.
   - The summary is trimmed and must then be 1 to 1,000 characters, over REST and the socket alike. Each of these returns `400` and leaves the room `OPEN`:

     ```bash
     close() { curl -s -X PATCH $BASE/chatrooms/$RID/status -H "Authorization: Bearer $AT" -H "$J" -d "{\"closingSummary\":\"$1\"}"; }
     close '   ' | jq -c .data.errors                               # ["closingSummary cannot be empty"]
     close "$(printf 'a%.0s' $(seq 1 1001))" | jq -c .data.errors   # ["closingSummary must be shorter than or equal to 1000 characters"]
     curl -s $BASE/chatrooms/$RID -H "Authorization: Bearer $CT" | jq -r .data.status   # OPEN
     ```

     `chat.html` doesn't send an empty or whitespace-only summary at all. A summary over 1,000 characters pasted into its Close Chat box is refused with the same length error, and the chat stays open.
   - Close it in the assigned admin's window with a summary such as `  Agreed on the oak desk  `. Both windows show the summary, without the surrounding spaces, and disconnect. Reconnecting is refused, and `O1` is now `PROCESSING`.
   - Or close it over REST instead: `close '  Agreed on the oak desk  ' | jq -c '.data | {status, closingSummary}'` gives `{"status":"CLOSED","closingSummary":"Agreed on the oak desk"}`.
   - Closing an already closed chat returns `200` and changes nothing, even with a different summary.

### 5. Completing the order

```bash
for i in 1 2; do status -X PATCH $BASE/orders/$O1/status -H "Authorization: Bearer $AT" -H "$J" -d '{"status":"COMPLETED"}' & done; wait
curl -s $BASE/orders/$O1/history -H "Authorization: Bearer $CT" | jq -c '.data[] | {from, to, actorId}'
status -X DELETE $BASE/orders/$O1 -H "Authorization: Bearer $CT"
```

The two simultaneous requests print `200` and `409`: only one completes the order. The history shows `REVIEW → PROCESSING → COMPLETED` with who made each change (`actorId`), and deleting a completed order returns `409`.

### 6. Domain events

```bash
psql() { docker compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c '$1'"; }
psql 'select type, "aggregateId", "occurredAt" from "AuditLog" order by "occurredAt" desc limit 5'
```

1. **Audit trail.** The audit log shows `OrderCompleted`, `ChatClosed` and `OrderCreated` for `O1`, each once.
2. **Broker.** In the RabbitMQ management UI (http://localhost:15672, guest/guest) you can see the `orders` and `orders.dlx` exchanges and the `orders.audit` and `orders.audit.dlq` queues.
3. **Outage.** Run `docker compose stop rabbitmq`, create an order, then run `psql 'select type, "publishedAt" from "OutboxEvent" order by "createdAt" desc limit 1'`: `publishedAt` is empty because the event is waiting in the outbox. Run `docker compose start rabbitmq`. Once RabbitMQ is healthy again (about 15 seconds), the event is published and appears in `AuditLog`.

### 7. More than one instance

```bash
docker compose down && make docker-scale-up
```

This runs `api-a` on :3001, `api-b` on :3002 and nginx on :8080. Set `BASE=http://localhost:3001/api/v1` and repeat the setup in step 1 (accounts and admins) and step 2 (an order). Then open `chat.html?server=http://localhost:3001` for the customer and `chat.html?server=http://localhost:3002` for the assigned admin. Messages, the close notice and the disconnect reach both windows, even though each is connected to a different instance.

### 8. Automated tests

```bash
make run-test       # unit tests
make run-e2e-test   # e2e tests, against their own database and RabbitMQ vhost
```

## Changelog

### December 2026 hardening

- The WebSocket handshake requires an access token; only the order's owner and the room's assigned admin can join.
- Only the assigned admin can close a chat, over the socket or REST, and both validate the closing summary the same way. Closing is idempotent and moves the order to `PROCESSING` in the same transaction.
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
- The `chat.html` test client can reauthenticate before its token expires and connect to any server URL.
- The Swagger docs cover every endpoint's request, response and error schemas, and the WebSocket protocol.
- Every REST response except sign-up, sign-in and refresh, success or error, uses one format: `{ status, message, data }`.
- CI runs lint, build, unit and e2e tests. The e2e tests use their own database and RabbitMQ vhost, and the API applies migrations on startup.

### Breaking changes

Changes that existing clients must adapt to:

- **Response format.** Every REST response except sign-up, sign-in and refresh is now wrapped as `{ status, message, data }` (see [Response format](#response-format)); `POST /auth/signup`, `/auth/signin` and `/auth/refresh` are unchanged. The result moves into `data`, for example `POST /orders` returns the order in `data`. Errors no longer have `statusCode` and `error`: `status` is `failed` or `error`, validation messages move from `message` to `data.errors`, and `currentStatus` moves to `data.currentStatus`. Socket acks and events are unchanged.
- **WebSocket authentication.** The handshake now requires an access token in `auth.token` (or an `Authorization: Bearer` header). The `uid` query parameter is ignored. Admins can only join rooms they are assigned to.
- **Closing a chat.** Only the admin assigned to the room can close it, over the socket (`closeChat`) or `PATCH /api/v1/chatrooms/:id/status`. Other admins get `403`. Closing over REST now also moves the order to `PROCESSING`, as the socket close always did. Closing a room that is already closed returns success and changes nothing; the REST route used to return `400`. Over REST, `closingSummary` now follows the socket's rules: it is trimmed and must be 1 to 1,000 characters, so a whitespace-only or longer summary returns `400`.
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

