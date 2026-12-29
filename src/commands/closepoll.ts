import { closePoll, findOpenPoll, getVoteCounts } from "../data/polls.js";
import { getMemberAccess } from "../permissions.js";
import { buildPollEmbed } from "../pollDmHandler.js";
import type { Command } from "../types/command.js";

export const name: Command["name"] = "closepoll";

export const execute: Command["execute"] = async (
  client,
  message,
): Promise<void> => {
  const userId = message.author?.id;
  if (!userId) return;
  const reply = (content: string) =>
    client.api.channels.createMessage(message.channel_id, { content });

  if (!message.guild_id) {
    await reply("Use `!closepoll` in the channel where the poll is.");
    return;
  }

  try {
    const access = await getMemberAccess(client, message.guild_id, userId);
    if (!access) return;

    // Replying to a poll picks that one; otherwise take the newest open poll here.
    // Admins can close any poll, everyone else only their own.
    const poll = await findOpenPoll({
      channelId: message.channel_id,
      ...(message.message_reference?.message_id
        ? { messageId: message.message_reference.message_id }
        : {}),
      ...(access.isAdmin ? {} : { creatorId: userId }),
    });
    if (!poll || !(await closePoll(poll.id))) {
      await reply(
        "I couldn't find an open poll here that you can close. You can close polls you made, and admins can close any poll.",
      );
      return;
    }

    if (poll.messageId) {
      const { counts, total } = await getVoteCounts(
        poll.id,
        poll.options.length,
      );
      const embed = buildPollEmbed(
        poll.question,
        poll.options,
        counts,
        total,
        true,
      );
      try {
        await client.api.channels.editMessage(poll.channelId, poll.messageId, {
          embeds: [embed] as never[],
        });
      } catch (error) {
        // The poll message may have been deleted; the poll is closed either way.
        console.error("Failed to update closed poll:", error);
      }
    }
    await client.api.channels.createMessage(message.channel_id, {
      content: `Poll closed: **${poll.question}**`,
      allowed_mentions: { parse: [] },
    });
  } catch (error) {
    console.error("Failed to close poll:", error);
    await reply("Something went wrong closing the poll. Please try again.");
  }
};
