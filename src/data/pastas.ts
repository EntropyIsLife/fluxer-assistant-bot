import { prisma } from "../db/client.js";

export async function addPasta(input: {
  guildId: string;
  content: string;
  addedBy: string;
}) {
  return prisma.pasta.create({ data: input });
}

export async function findPasta(guildId: string, content: string) {
  return prisma.pasta.findFirst({ where: { guildId, content } });
}

export async function countPastas(guildId: string): Promise<number> {
  return prisma.pasta.count({ where: { guildId } });
}

export async function getRandomPasta(guildId: string) {
  const count = await countPastas(guildId);
  if (count === 0) return null;
  return prisma.pasta.findFirst({
    where: { guildId },
    orderBy: { id: "asc" },
    skip: Math.floor(Math.random() * count),
  });
}

/** One page of the list, newest first. */
export async function listPastas(guildId: string, page: number, size: number) {
  return prisma.pasta.findMany({
    where: { guildId },
    orderBy: { id: "desc" },
    skip: (page - 1) * size,
    take: size,
  });
}

/** Pass addedBy to allow removing only that person's own. */
export async function removePasta(
  id: number,
  guildId: string,
  addedBy?: string,
): Promise<boolean> {
  const { count } = await prisma.pasta.deleteMany({
    where: { id, guildId, ...(addedBy ? { addedBy } : {}) },
  });
  return count > 0;
}
