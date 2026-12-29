-- CreateTable
CREATE TABLE "Pasta" (
    "id" SERIAL NOT NULL,
    "guildId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "addedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Pasta_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Pasta_guildId_idx" ON "Pasta"("guildId");
