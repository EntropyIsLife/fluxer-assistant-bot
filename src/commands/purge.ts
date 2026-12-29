import { createPurgeSession } from "../purgeSession.js";
import type {
  BotClient,
  Command,
  MessageCreatePayload,
} from "../types/command.js";

const MAX_PURGE = 100;
const CONFIRMATION_DELAY_MS = 10_000;

export const name: Command["name"] = "purge";

export async function execute(
  client: BotClient,
  message: MessageCreatePayload,
  args: string[],
): Promise<void> {
  const guildId = message.guild_id;

  if (!guildId) {
    await client.api.channels.createMessage(message.channel_id, {
      content: "This command can only be used in a server.",
    });
    return;
  }

  // ── Purge all ──
  if (args[0]?.toLowerCase() === "all") {
    if (!message.author?.id) return;
    createPurgeSession(message.author.id, message.channel_id);
    await client.api.channels.createMessage(message.channel_id, {
      content:
        "**THIS WILL DELETE ALL THE MESSAGES IN THIS CHANNEL, ARE YOU SURE YOU WANT TO DO THIS?(y/n)**",
    });
    return;
  }

  const count = Number(args[0]);

  if (!args[0] || !Number.isInteger(count) || count < 1) {
    await client.api.channels.createMessage(message.channel_id, {
      content:
        "Usage: `!purge <number>` or `!purge all` — number must be between 1 and 100.",
    });
    return;
  }

  if (count > MAX_PURGE) {
    await client.api.channels.createMessage(message.channel_id, {
      content: `You can only purge up to ${MAX_PURGE} messages at a time.`,
    });
    return;
  }

  let fetched: { id: string }[];
  try {
    fetched = await client.api.channels.getMessages(message.channel_id, {
      // The command itself is removed separately: asking for count + 1 would
      // go over the limit of 100 messages per request.
      limit: count,
      before: message.id,
    });
  } catch (error) {
    console.error("Failed to fetch messages:", error);
    await client.api.channels.createMessage(message.channel_id, {
      content:
        "Failed to fetch messages. Make sure I have the **Read Message History** permission.",
    });
    return;
  }

  const messageIds = fetched.map((m) => m.id);

  if (messageIds.length === 0) {
    await client.api.channels.createMessage(message.channel_id, {
      content: "No messages found to delete.",
    });
    return;
  }

  // Delete messages one by one — the local API may not support bulk delete
  const results = await Promise.allSettled(
    messageIds.map((id) =>
      client.api.channels.deleteMessage(message.channel_id, id),
    ),
  );
  const purgedCount = results.filter((r) => r.status === "fulfilled").length;
  const failedCount = results.length - purgedCount;
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("Failed to delete message:", result.reason);
    }
  }

  if (purgedCount === 0) {
    await client.api.channels.createMessage(message.channel_id, {
      content:
        "Failed to delete messages. Make sure I have the **Manage Messages** permission.",
    });
    return;
  }

  try {
    await client.api.channels.deleteMessage(message.channel_id, message.id);
  } catch {
    // The command message may already be gone
  }

  const confirmation = await client.api.channels.createMessage(
    message.channel_id,
    {
      content:
        `${purgedCount} message${purgedCount === 1 ? " has" : "s have"} been purged from chat history.` +
        (failedCount > 0 ? ` ${failedCount} couldn't be deleted.` : ""),
    },
  );

  setTimeout(async () => {
    try {
      await client.api.channels.deleteMessage(
        message.channel_id,
        confirmation.id,
      );
    } catch {
      // Confirmation message may already be deleted
    }
  }, CONFIRMATION_DELAY_MS);
}
