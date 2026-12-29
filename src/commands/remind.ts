import {
  cancelChannelReminder,
  createReminder,
  getChannelReminders,
  getUserReminders,
} from "../data/reminders.js";
import { parseLeadingTime } from "../parseTime.js";
import { getMemberAccess } from "../permissions.js";
import {
  MAX_ACTIVE_REMINDERS,
  MAX_DURATION_MS,
  MAX_MESSAGE_LENGTH,
  MIN_DURATION_MS,
} from "../reminderLimits.js";
import type { Command } from "../types/command.js";

export const name: Command["name"] = "remind";

const USAGE =
  "**Usage:**\n" +
  "`!remind <time> <message>` — Post a reminder in this channel\n" +
  "Reply to a message with `!remind <time>` to quote it (adding a message is optional)\n" +
  "`!remind list` — View upcoming reminders in this channel\n" +
  "`!remind cancel <id>` — Cancel a reminder\n\n" +
  "**Time examples:** `30m`, `2h`, `1d12h`, `1w`, `2 hours 30 minutes`";

export const execute: Command["execute"] = async (
  client,
  message,
  args,
): Promise<void> => {
  const userId = message.author?.id;
  if (!userId) return;
  const guildId = message.guild_id;
  // Never ping anyone from these replies; only the reminder itself pings.
  const say = (content: string) =>
    client.api.channels.createMessage(message.channel_id, {
      content,
      allowed_mentions: { parse: [] },
    });

  if (!guildId) {
    await say(
      "`!remind` posts in a server channel, so use it there. In DMs, use `!remindme`.",
    );
    return;
  }

  const subcommand = args.length <= 2 ? args[0]?.toLowerCase() : undefined;

  if (subcommand === "list" && args.length === 1) {
    const reminders = await getChannelReminders(message.channel_id);
    if (reminders.length === 0) {
      await say("There are no upcoming reminders in this channel.");
      return;
    }
    const lines = reminders.map((r) => {
      const timestamp = Math.floor(r.remindAt.getTime() / 1000);
      const text = r.message || "(quoted message)";
      const preview = text.length > 60 ? `${text.slice(0, 57)}...` : text;
      return `(ID: ${r.id}) <t:${timestamp}:R> by <@${r.userId}> — ${preview}`;
    });
    await say(`**Reminders in this channel**\n\n${lines.join("\n")}`);
    return;
  }

  if (subcommand === "cancel") {
    const id = /^#?(\d{1,9})$/.exec(args[1] ?? "")?.[1];
    if (!id) {
      await say(
        "Please give a reminder ID. Use `!remind list` to see the reminders here.",
      );
      return;
    }
    let isAdmin = false;
    try {
      const access = await getMemberAccess(client, guildId, userId);
      isAdmin = access?.isAdmin ?? false;
    } catch (error) {
      // They can still cancel their own.
      console.error("Failed to check admin permissions:", error);
    }
    const cancelled = await cancelChannelReminder(
      Number(id),
      guildId,
      isAdmin ? undefined : userId,
    );
    await say(
      cancelled
        ? `Reminder **#${id}** has been cancelled.`
        : "I couldn't find an upcoming reminder with that ID that you can cancel.",
    );
    return;
  }

  if (args.length === 0) {
    await say(USAGE);
    return;
  }

  const parsed = parseLeadingTime(args.join(" "));
  if (!parsed) {
    await say(`I couldn't find a time at the start.\n\n${USAGE}`);
    return;
  }
  const { durationMs, rest: text } = parsed;

  if (durationMs < MIN_DURATION_MS) {
    await say("Reminders must be at least **30 seconds** in the future.");
    return;
  }
  if (durationMs > MAX_DURATION_MS) {
    await say("Reminders cannot be more than **1 year** in the future.");
    return;
  }

  // Type 0 (or missing) is a normal reply; other types are forwards.
  const reference = message.message_reference;
  const quotedMessageId = reference?.type ? undefined : reference?.message_id;
  if (!text && !quotedMessageId) {
    await say(
      "What should I remind everyone about? Add a message after the time, or reply to a message with this command.",
    );
    return;
  }
  if (text.length > MAX_MESSAGE_LENGTH) {
    await say(
      `Reminder message is too long (max ${MAX_MESSAGE_LENGTH} characters).`,
    );
    return;
  }

  const existing = await getUserReminders(userId);
  if (existing.length >= MAX_ACTIVE_REMINDERS) {
    await say(
      `You have too many active reminders (max ${MAX_ACTIVE_REMINDERS}). Cancel some first; \`!remindme list\` shows all of yours.`,
    );
    return;
  }

  const remindAt = new Date(Date.now() + durationMs);
  const reminder = await createReminder({
    userId,
    channelId: message.channel_id,
    guildId,
    message: text,
    remindAt,
    inChannel: true,
    quotedMessageId,
  });

  const timestamp = Math.floor(remindAt.getTime() / 1000);
  await say(
    `Got it! I'll post a reminder here <t:${timestamp}:R> (<t:${timestamp}:f>)${quotedMessageId ? ", quoting the message you replied to" : ""}.\n` +
      `To cancel: \`!remind cancel ${reminder.id}\``,
  );
};
