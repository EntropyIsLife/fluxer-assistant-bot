import { prisma } from "../db/client.js";

export async function createReminder(input: {
  userId: string;
  channelId: string;
  guildId?: string;
  message: string;
  remindAt: Date;
  inChannel?: boolean;
  quotedMessageId?: string;
}) {
  return prisma.reminder.create({ data: input });
}

export async function getDueReminders() {
  return prisma.reminder.findMany({
    where: { fired: false, remindAt: { lte: new Date() } },
    orderBy: { remindAt: "asc" },
  });
}

export async function markReminderFired(id: number) {
  return prisma.reminder.update({
    where: { id },
    data: { fired: true },
  });
}

export async function getUserReminders(userId: string) {
  return prisma.reminder.findMany({
    where: { userId, fired: false },
    orderBy: { remindAt: "asc" },
  });
}

export async function cancelReminder(id: number, userId: string) {
  const reminder = await prisma.reminder.findUnique({ where: { id } });
  if (!reminder || reminder.userId !== userId || reminder.fired) return null;
  return prisma.reminder.update({
    where: { id },
    data: { fired: true },
  });
}

/** Upcoming !remind reminders in a channel, from anyone. */
export async function getChannelReminders(channelId: string) {
  return prisma.reminder.findMany({
    where: { channelId, inChannel: true, fired: false },
    orderBy: { remindAt: "asc" },
    take: 20,
  });
}

/** Cancels a !remind reminder in a server. Pass userId to allow only their own. */
export async function cancelChannelReminder(
  id: number,
  guildId: string,
  userId?: string,
): Promise<boolean> {
  const { count } = await prisma.reminder.updateMany({
    where: {
      id,
      guildId,
      inChannel: true,
      fired: false,
      ...(userId ? { userId } : {}),
    },
    data: { fired: true },
  });
  return count > 0;
}
