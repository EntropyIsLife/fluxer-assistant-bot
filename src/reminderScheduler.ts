import type { Client } from "@discordjs/core";
import { getDueReminders, markReminderFired } from "./data/reminders.js";
import { getMemberAccess } from "./permissions.js";

const POLL_INTERVAL_MS = 15_000; // Check every 15 seconds
const MAX_QUOTE_LENGTH = 1000;

type DueReminder = Awaited<ReturnType<typeof getDueReminders>>[number];

let intervalId: ReturnType<typeof setInterval> | null = null;
let processing = false;

/** Rejected by the server for good (deleted channel, no access), so retrying is pointless. */
function isPermanent(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 400 || status === 403 || status === 404;
}

/** !remindme: DM the user, or fall back to the channel they used. */
async function deliverToUser(
  client: Client,
  reminder: DueReminder,
): Promise<void> {
  try {
    const dmChannel = await client.api.users.createDM(reminder.userId);
    const dm = dmChannel as { id: string };

    const channelLink = reminder.guildId
      ? `\n**From:** <#${reminder.channelId}>`
      : "";

    await client.api.channels.createMessage(dm.id, {
      content:
        `**Reminder!** You asked me to remind you:\n\n` +
        `> ${reminder.message}${channelLink}`,
    });
  } catch {
    await client.api.channels.createMessage(reminder.channelId, {
      content: `<@${reminder.userId}> **Reminder:**\n\n> ${reminder.message}`,
      allowed_mentions: { users: [reminder.userId] },
    });
  }
}

/** The quoted message as an embed. Embeds never ping the people they mention. */
async function buildQuote(client: Client, reminder: DueReminder) {
  if (!reminder.quotedMessageId) return null;
  try {
    // Fetched now rather than saved, so edits and deletions are respected.
    const quoted = (await client.api.channels.getMessage(
      reminder.channelId,
      reminder.quotedMessageId,
    )) as unknown as {
      content?: string;
      attachments?: unknown[];
      author: { username: string; global_name?: string | null };
    };
    const text = quoted.content ?? "";
    const files = quoted.attachments?.length ?? 0;
    const parts = [
      text.length > MAX_QUOTE_LENGTH
        ? `${text.slice(0, MAX_QUOTE_LENGTH)}…`
        : text,
      files > 0 ? `📎 ${files} attachment${files === 1 ? "" : "s"}` : "",
    ].filter(Boolean);
    return {
      author: { name: quoted.author.global_name || quoted.author.username },
      description: parts.join("\n\n") || "*(no text)*",
      color: 0x5865f2,
    };
  } catch (error) {
    if (!isPermanent(error)) throw error;
    return {
      description: "*The original message is no longer available.*",
      color: 0x5865f2,
    };
  }
}

/** !remind: post in the channel for everyone. */
async function deliverToChannel(
  client: Client,
  reminder: DueReminder,
): Promise<void> {
  const quote = await buildQuote(client, reminder);
  // Anyone can ping people by name, but only admins can ping roles or everyone.
  const access = reminder.guildId
    ? await getMemberAccess(client, reminder.guildId, reminder.userId)
    : null;
  const parse = access?.isAdmin ? ["users", "roles", "everyone"] : ["users"];

  const text = reminder.message ? `\n${reminder.message}` : "";
  const body = {
    content: `⏰ **Reminder** from <@${reminder.userId}>${text}`,
    allowed_mentions: { parse: parse as never[] },
  };
  // Link to the original when it still exists, so people can jump to it.
  const reference =
    quote && "author" in quote && reminder.quotedMessageId
      ? { message_reference: { message_id: reminder.quotedMessageId } }
      : {};
  await client.api.channels.createMessage(reminder.channelId, {
    ...body,
    ...reference,
    ...(quote ? { embeds: [quote] as never[] } : {}),
  });
}

export async function processDueReminders(client: Client): Promise<void> {
  // A slow round must not overlap the next one, or reminders would send twice.
  if (processing) return;
  processing = true;
  try {
    for (const reminder of await getDueReminders()) {
      try {
        if (reminder.inChannel) await deliverToChannel(client, reminder);
        else await deliverToUser(client, reminder);
      } catch (error) {
        console.error(`Failed to deliver reminder ${reminder.id}:`, error);
        // Keep it for the next round if Fluxer is just down, e.g. updating.
        if (!isPermanent(error)) continue;
      }
      await markReminderFired(reminder.id);
    }
  } catch (error) {
    console.error("Error processing reminders:", error);
  } finally {
    processing = false;
  }
}

export function startReminderScheduler(client: Client): void {
  if (intervalId) return;
  console.log("[reminders] Scheduler started");
  intervalId = setInterval(() => processDueReminders(client), POLL_INTERVAL_MS);
}

export function stopReminderScheduler(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    console.log("[reminders] Scheduler stopped");
  }
}
