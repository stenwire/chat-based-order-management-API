import { INestApplicationContext, Logger } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import { ServerOptions } from 'socket.io';

// Routes room broadcasts and disconnects through Redis pub/sub, so clients
// connected to different API instances share the same rooms.
export class RedisIoAdapter extends IoAdapter {
  private readonly logger = new Logger(RedisIoAdapter.name);
  private adapterConstructor?: ReturnType<typeof createAdapter>;
  private clients: ReturnType<typeof createClient>[] = [];

  constructor(
    app: INestApplicationContext,
    private readonly redisUrl: string,
    private readonly key = 'socket.io',
  ) {
    super(app);
  }

  async connectToRedis(): Promise<void> {
    const pub = createClient({ url: this.redisUrl });
    const sub = pub.duplicate();
    for (const client of [pub, sub]) {
      client.on('error', (error) =>
        this.logger.warn(`Redis error: ${error.message}`),
      );
    }
    await Promise.all([pub.connect(), sub.connect()]);

    this.clients = [pub, sub];
    this.adapterConstructor = createAdapter(pub, sub, { key: this.key });
  }

  createIOServer(port: number, options?: ServerOptions) {
    const server = super.createIOServer(port, options);
    if (this.adapterConstructor) {
      server.adapter(this.adapterConstructor);
    }
    return server;
  }

  async dispose() {
    await Promise.all(
      this.clients.map((client) => client.quit().catch(() => undefined)),
    );
    this.clients = [];
  }
}
