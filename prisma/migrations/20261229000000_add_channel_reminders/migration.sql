-- AlterTable
ALTER TABLE "Reminder" ADD COLUMN     "inChannel" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "quotedMessageId" TEXT;
