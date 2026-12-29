import { prisma } from "../db/client.js";

export async function createPoll(input: {
  question: string;
  options: string[];
  guildId: string;
  channelId: string;
  messageId?: string;
  creatorId: string;
}) {
  return prisma.poll.create({ data: input });
}

export async function setPollMessageId(pollId: string, messageId: string) {
  return prisma.poll.update({
    where: { id: pollId },
    data: { messageId },
  });
}

export async function getPoll(pollId: string) {
  return prisma.poll.findUnique({
    where: { id: pollId },
    include: { votes: true },
  });
}

export async function upsertVote(
  pollId: string,
  userId: string,
  optionIdx: number,
) {
  return prisma.pollVote.upsert({
    where: { pollId_userId: { pollId, userId } },
    update: { optionIdx },
    create: { pollId, userId, optionIdx },
  });
}

export async function removeVote(
  pollId: string,
  userId: string,
  optionIdx: number,
) {
  return prisma.pollVote.deleteMany({
    where: { pollId, userId, optionIdx },
  });
}

export async function getVoteCounts(pollId: string, optionCount: number) {
  const votes = await prisma.pollVote.findMany({ where: { pollId } });
  const counts = new Array<number>(optionCount).fill(0);
  for (const vote of votes) {
    if (vote.optionIdx >= 0 && vote.optionIdx < optionCount) {
      counts[vote.optionIdx]++;
    }
  }
  return { counts, total: votes.length };
}

/** Newest open poll in a channel, optionally one message or one creator only. */
export async function findOpenPoll(filter: {
  channelId: string;
  messageId?: string;
  creatorId?: string;
}) {
  return prisma.poll.findFirst({
    where: { ...filter, active: true },
    orderBy: { createdAt: "desc" },
  });
}

/** Closes a poll. Returns false if it was already closed. */
export async function closePoll(pollId: string): Promise<boolean> {
  const { count } = await prisma.poll.updateMany({
    where: { id: pollId, active: true },
    data: { active: false },
  });
  return count > 0;
}
