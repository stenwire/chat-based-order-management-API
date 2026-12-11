import { INestApplication } from '@nestjs/common';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AddressInfo } from 'net';
import { io, Socket } from 'socket.io-client';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { API_PREFIX, configureApp } from '../src/app.setup';
import { PrismaService } from '../src/prisma/prisma.service';

export const API = `/${API_PREFIX}`;

export interface TestContext {
  app: INestApplication;
  prisma: PrismaService;
  jwt: JwtService;
  baseUrl: string;
}

export interface TestUser {
  id: string;
  email: string;
  role: UserRole;
  token: string;
}

export async function createTestApp(): Promise<TestContext> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = await configureApp(moduleRef.createNestApplication());
  await app.listen(0);
  const { port } = app.getHttpServer().address() as AddressInfo;

  return {
    app,
    prisma: app.get(PrismaService),
    jwt: app.get(JwtService),
    baseUrl: `http://127.0.0.1:${port}`,
  };
}

export async function cleanDatabase(prisma: PrismaService) {
  await prisma.auditLog.deleteMany();
  await prisma.outboxEvent.deleteMany();
  await prisma.message.deleteMany();
  await prisma.chatRoom.deleteMany();
  await prisma.order.deleteMany();
  await prisma.user.deleteMany();
}

export function signAccessToken(
  jwt: JwtService,
  payload: Record<string, unknown>,
  options: JwtSignOptions = { expiresIn: '15m' },
) {
  return jwt.sign(payload, {
    secret: process.env.JWT_ACCESS_SECRET,
    ...options,
  });
}

export async function createUser(
  ctx: TestContext,
  role: UserRole,
  name = `${role} user`,
): Promise<TestUser> {
  const email = `${role.toLowerCase()}-${randomUUID()}@example.com`;
  const user = await ctx.prisma.user.create({
    data: { email, password: 'hashedPassword123', role, name },
  });

  return {
    id: user.id,
    email,
    role,
    token: signAccessToken(ctx.jwt, { sub: user.id, email, role }),
  };
}

export async function createOrder(ctx: TestContext, user: TestUser) {
  const response = await request(ctx.app.getHttpServer())
    .post(`${API}/orders`)
    .set('Authorization', `Bearer ${user.token}`)
    .send({
      description: 'Test order',
      specifications: { type: 'test' },
      quantity: 1,
    })
    .expect(201);

  return response.body.data as { id: string; status: string };
}

export interface HistoryPage {
  messages: any[];
  hasMore: boolean;
  nextBefore: string | null;
}

export interface ChatConnection {
  socket: Socket;
  history?: unknown[];
  page?: HistoryPage;
  error?: string;
}

export interface ConnectOptions {
  orderId?: string;
  token?: string;
  headerToken?: string;
  query?: Record<string, string>;
}

// Resolves on the server's first verdict: `chatHistory` (joined) or `error`.
export function connectChat(
  baseUrl: string,
  { orderId, token, headerToken, query = {} }: ConnectOptions,
): Promise<ChatConnection> {
  const socket = io(baseUrl, {
    path: `${API}/chat`,
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    query: orderId ? { oid: orderId, ...query } : query,
    auth: token ? { token } : {},
    extraHeaders: headerToken
      ? { Authorization: `Bearer ${headerToken}` }
      : undefined,
  });

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('No chatHistory or error event within 5s'));
    }, 5000);

    socket.once('chatHistory', (page: HistoryPage) => {
      clearTimeout(timer);
      resolve({ socket, history: page.messages, page });
    });
    socket.once('error', (error: { message: string }) => {
      clearTimeout(timer);
      resolve({ socket, error: error.message });
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

export function waitForDisconnect(socket: Socket): Promise<void> {
  if (socket.disconnected) {
    return Promise.resolve();
  }
  return new Promise((resolve) => socket.once('disconnect', () => resolve()));
}
