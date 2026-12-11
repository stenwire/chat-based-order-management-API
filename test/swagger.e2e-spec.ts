import { OpenAPIObject } from '@nestjs/swagger';
import { buildOpenApiDocument } from '../src/docs/swagger';
import { createTestApp, TestContext } from './support';

type Operation = {
  summary?: string;
  description?: string;
  security?: unknown[];
  parameters?: { in: string; name: string; schema?: { format?: string } }[];
  requestBody?: { content: Record<string, { schema: { $ref?: string } }> };
  responses: Record<
    string,
    {
      content?: Record<
        string,
        { schema: Record<string, any>; examples?: Record<string, any> }
      >;
    }
  >;
};

const PUBLIC = [
  'POST /api/v1/auth/signup',
  'POST /api/v1/auth/signin',
  'POST /api/v1/auth/refresh',
];
const NO_BODY = ['POST /api/v1/auth/logout'];
// Keeps its original format; see RAW_RESPONSE_ROUTES.
const RAW = ['POST /api/v1/auth/signin'];

describe('OpenAPI document (e2e)', () => {
  let ctx: TestContext;
  let doc: OpenAPIObject;
  let operations: [string, Operation][];

  const schemaName = (ref?: string) =>
    ref?.replace('#/components/schemas/', '');
  const component = (ref?: string) =>
    doc.components?.schemas?.[schemaName(ref) ?? ''] as
      | { properties?: Record<string, unknown> }
      | undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
    doc = buildOpenApiDocument(ctx.app);
    operations = Object.entries(doc.paths).flatMap(([path, item]) =>
      Object.entries(item as Record<string, Operation>).map(
        ([method, op]) =>
          [`${method.toUpperCase()} ${path}`, op] as [string, Operation],
      ),
    );
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('documents every route', () => {
    expect(operations.map(([name]) => name).sort()).toEqual(
      [
        'POST /api/v1/auth/signup',
        'POST /api/v1/auth/signin',
        'POST /api/v1/auth/refresh',
        'POST /api/v1/auth/logout',
        'GET /api/v1/auth/me',
        'POST /api/v1/orders',
        'GET /api/v1/orders',
        'GET /api/v1/orders/{id}',
        'GET /api/v1/orders/{id}/history',
        'PATCH /api/v1/orders/{id}',
        'PATCH /api/v1/orders/{id}/status',
        'DELETE /api/v1/orders/{id}',
        'GET /api/v1/chatrooms',
        'GET /api/v1/chatrooms/{id}',
        'PATCH /api/v1/chatrooms/{id}/status',
        'POST /api/v1/chatrooms/{id}/claim',
        'GET /api/v1/chatrooms/{id}/messages',
        'GET /api/v1/chatrooms/order/{orderId}',
      ].sort(),
    );
  });

  it('gives every operation a summary and a description', () => {
    for (const [name, op] of operations) {
      expect({ name, summary: !!op.summary }).toEqual({ name, summary: true });
      expect({ name, description: !!op.description }).toEqual({
        name,
        description: true,
      });
    }
  });

  it('gives every success response a schema', () => {
    for (const [name, op] of operations) {
      const success = Object.entries(op.responses).filter(([code]) =>
        code.startsWith('2'),
      );
      expect({ name, successes: success.length }).toEqual({
        name,
        successes: 1,
      });
      const schema = success[0][1].content?.['application/json']?.schema;
      if (RAW.includes(name)) {
        expect({ name, ref: schemaName(schema?.$ref) }).toEqual({
          name,
          ref: 'TokenDto',
        });
        continue;
      }
      expect({ name, envelope: Object.keys(schema?.properties ?? {}) }).toEqual(
        { name, envelope: ['status', 'message', 'data'] },
      );
      if (!NO_BODY.includes(name)) {
        const data = schema?.properties.data;
        expect({ name, data: !!(data.$ref || data.items?.$ref) }).toEqual({
          name,
          data: true,
        });
      }
    }
  });

  it('describes every error response with the error schema', () => {
    for (const [name, op] of operations) {
      for (const [code, response] of Object.entries(op.responses)) {
        if (!code.startsWith('4')) continue;
        const ref = response.content?.['application/json']?.schema.$ref;
        // Order conflicts add currentStatus; other conflicts don't.
        const expected = RAW.includes(name)
          ? 'LegacyErrorResponseDto'
          : code === '400'
            ? 'ValidationErrorResponseDto'
            : code === '409' && !name.includes('/auth/')
              ? 'ConflictResponseDto'
              : 'ErrorResponseDto';
        expect({ name, code, schema: schemaName(ref) }).toEqual({
          name,
          code,
          schema: expected,
        });
      }
    }
  });

  it('requires the access token everywhere except sign-up, sign-in and refresh', () => {
    for (const [name, op] of operations) {
      const isPublic = PUBLIC.includes(name);
      expect({ name, secured: !!op.security?.length }).toEqual({
        name,
        secured: !isPublic,
      });
      if (!isPublic) {
        expect({ name, has401: '401' in op.responses }).toEqual({
          name,
          has401: true,
        });
      }
    }
  });

  it('gives every request body a schema with properties', () => {
    for (const [name, op] of operations) {
      if (!op.requestBody) continue;
      const ref = op.requestBody.content['application/json'].schema.$ref;
      expect({ name, properties: !!component(ref)?.properties }).toEqual({
        name,
        properties: true,
      });
    }
  });

  it('documents path IDs as UUIDs', () => {
    for (const [name, op] of operations) {
      for (const param of op.parameters ?? []) {
        if (param.in !== 'path') continue;
        expect({
          name,
          param: param.name,
          format: param.schema?.format,
        }).toEqual({
          name,
          param: param.name,
          format: 'uuid',
        });
      }
    }
  });

  it('documents the closing summary rules for REST and the socket', () => {
    const [, close] = operations.find(
      ([name]) => name === 'PATCH /api/v1/chatrooms/{id}/status',
    )!;
    const summary = (
      component('#/components/schemas/CloseChatDto') as {
        properties: Record<string, { minLength?: number; maxLength?: number }>;
      }
    ).properties.closingSummary;
    const examples = close.responses['400'].content?.['application/json']
      ?.examples as Record<string, { value: { data: { errors: string[] } } }>;

    expect(summary).toMatchObject({ minLength: 1, maxLength: 1000 });
    expect(close.description).toContain('1 to 1,000 characters');
    expect(
      Object.values(examples).map(({ value }) => value.data.errors),
    ).toEqual([
      ['closingSummary cannot be empty'],
      ['closingSummary must be shorter than or equal to 1000 characters'],
    ]);
    expect(doc.info.description).toMatch(
      /`closeChat`[^\n]*1 to 1,000 characters/,
    );
  });

  it('lists the socket payload schemas and describes the socket protocol', () => {
    for (const name of [
      'SendMessageDto',
      'CloseChatDto',
      'ReauthenticateDto',
      'MessageDto',
      'MessagePageDto',
      'SendMessageAckDto',
      'SocketFailureAckDto',
      'ChatClosedEventDto',
      'SocketErrorDto',
    ]) {
      expect(
        component(`#/components/schemas/${name}`)?.properties,
      ).toBeDefined();
    }
    expect(doc.info.description).toContain('/api/v1/chat');
  });
});
