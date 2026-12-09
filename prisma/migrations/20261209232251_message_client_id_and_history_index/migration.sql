-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "clientMessageId" TEXT;

-- CreateIndex
CREATE INDEX "Message_chatRoomId_createdAt_id_idx" ON "Message"("chatRoomId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Message_chatRoomId_clientMessageId_key" ON "Message"("chatRoomId", "clientMessageId");

