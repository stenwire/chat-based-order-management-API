import { Module } from '@nestjs/common';
import { ChatRoomsService } from './chatrooms.service';
import { ChatRoomsController } from './chatrooms.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { OrdersModule } from '../orders/orders.module';
import { ChatsModule } from '../chats/chats.module';

@Module({
  imports: [PrismaModule, OrdersModule, ChatsModule],
  controllers: [ChatRoomsController],
  providers: [ChatRoomsService],
})
export class ChatroomsModule {}
