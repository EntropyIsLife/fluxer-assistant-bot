import type { Command } from "../types/command.js";

export const name: Command["name"] = "help";

export const execute: Command["execute"] = async (
  client,
  message,
): Promise<void> => {
  const helpText =
    "**Throat Bot Commands**\n" +
    "`!help` — Show this help message. Can be used in a server channel or DM.\n\n" +
    "`!ping` — Check if the bot is online. Can be used in a server channel or DM.\n\n" +
    "`!poll` — Start creating a poll. Send this command via DM to the bot, or use it in a server channel and the bot will DM you to walk through the setup. You can post it in any channel where you can post yourself.\n" +
    "> `!closepoll` — End voting on the newest open poll in the channel, or reply to a poll with it to pick that one. Works for polls you made; admins can close any poll.\n\n" +
    "`!remindme <time> <message>` — Set a reminder. The `<time>` field accepts units like `s` (seconds), `m` (minutes), `h` (hours), `d` (days), and `w` (weeks). You can combine them together.\n" +
    "> `!remindme list` — View your active reminders.\n" +
    "> `!remindme cancel <id>` — Cancel a reminder by its ID (shown when created or in `!remindme list`).\n" +
    "> **Examples:**\n" +
    "> `!remindme 30m take out the trash` — 30 minutes\n" +
    "> `!remindme 2h check the oven` — 2 hours\n" +
    "> `!remindme 1d12h submit report` — 1 day and 12 hours\n" +
    "> `!remindme 1w review PR` — 1 week\n\n" +
    "`!remind <time> <message>` — Like `!remindme`, but posts the reminder in this channel for everyone. Reply to a message with it to quote that message. Server only.\n" +
    "> `!remind list` — View upcoming reminders in this channel.\n" +
    "> `!remind cancel <id>` — Cancel one of yours (admins can cancel any).\n\n" +
    "`!insult` — Generate a random insult. Can be used in a server channel or DM.\n\n" +
    "`!pasta` — Post a random copypasta from this server's own list. Server only.\n" +
    "> Reply to a message with `!pasta add` — Save it to the list.\n" +
    "> `!pasta list` — See what's saved.\n" +
    "> `!pasta remove <id>` — Remove one you added (admins can remove any).\n\n" +
    "`!prompt <question>` — Ask the AI something. Can be used in a server channel or DM.\n" +
    "> Reply to a message with `!prompt <question>` — Ask about that message, or continue from one of the AI's answers.\n" +
    "> It can see pictures and GIFs (one still frame), and searches the web when it needs to.\n" +
    "> `!prompt search <question>` — Make it search the web first.\n" +
    "> `!prompt model` — See which AI model is running.\n\n" +
    "`!purge <number>` — Delete the specified number of messages from the channel (max 100). Admins only.\n" +
    "> `!purge all` — Delete **all** messages in the channel (requires double confirmation). Admins only.\n\n" +
    "`!coinflip` — Flip a coin. Can be used in a server channel or DM.\n\n" +
    "`!blackjack` — Play a game of blackjack against the dealer. Use `!hit` to draw a card and `!stand` to hold. Can be used in a server channel or DM.\n" +
    "> `!blackjack standing` — View your blackjack win/loss record.\n\n";
  // If used in a server, DM the help text and leave a brief confirmation
  if (message.guild_id && message.author?.id) {
    try {
      const dmChannel = await client.api.users.createDM(message.author.id);
      const dm = dmChannel as { id: string };
      await client.api.channels.createMessage(dm.id, {
        content: helpText,
      });
    } catch (error) {
      console.error("Failed to DM help:", error);
      await client.api.channels.createMessage(message.channel_id, {
        content:
          "I couldn't send you a DM. Please make sure your DMs are open and try again.",
      });
      return;
    }

    const confirmation = await client.api.channels.createMessage(
      message.channel_id,
      { content: "I have sent you help, check your DMs!" },
    );

    // Delete the user's !help message and the confirmation after 10 seconds
    setTimeout(async () => {
      try {
        await client.api.channels.deleteMessage(message.channel_id, message.id);
        await client.api.channels.deleteMessage(
          message.channel_id,
          (confirmation as { id: string }).id,
        );
      } catch {
        // Silently ignore if messages were already deleted or bot lacks permissions
      }
    }, 10_000);
  } else {
    // In DMs, just send the help text directly
    await client.api.channels.createMessage(message.channel_id, {
      content: helpText,
    });
  }
};
