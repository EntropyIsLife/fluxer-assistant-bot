import { createPoll, setPollMessageId } from "./data/polls.js";
import {
  canPostInChannel,
  type GuildChannel,
  getMemberAccess,
} from "./permissions.js";
import { deleteSession, getSession, updateSession } from "./pollSession.js";
import type { BotClient, MessageCreatePayload } from "./types/command.js";

// Embed titles can hold 256 characters, including the icon.
const MAX_QUESTION_LENGTH = 250;
const MAX_OPTION_LENGTH = 200;

// ── Number emojis for reaction-based voting ─────────────────────────

const NUMBER_EMOJIS = [
  "1\u20E3",
  "2\u20E3",
  "3\u20E3",
  "4\u20E3",
  "5\u20E3",
  "6\u20E3",
  "7\u20E3",
  "8\u20E3",
  "9\u20E3",
  "\uD83D\uDD1F",
];

// ── Embed builders ──────────────────────────────────────────────────

export function buildPollEmbed(
  question: string,
  options: string[],
  counts?: number[],
  total?: number,
  closed = false,
) {
  const totalVotes = total ?? 0;
  const lines = options.map((opt, i) => {
    const emoji = NUMBER_EMOJIS[i] ?? `${i + 1}.`;
    if (counts && totalVotes > 0) {
      const count = counts[i] ?? 0;
      const pct = (count / totalVotes) * 100;
      const filled = Math.round(pct / 5);
      const bar = "\u2588".repeat(filled) + "\u2591".repeat(20 - filled);
      return `${emoji}  **${opt}**\n${bar}  ${pct.toFixed(1)}% (${count} vote${count !== 1 ? "s" : ""})`;
    }
    return `${emoji}  **${opt}**`;
  });

  const footer = closed
    ? `\n\n*Poll closed. Total votes: ${totalVotes}*`
    : totalVotes > 0
      ? `\n\n*Total votes: ${totalVotes}*`
      : "\n\n*Vote by reacting!*";

  return {
    title: `\uD83D\uDCCA  ${question}`,
    description: lines.join("\n\n") + footer,
    color: 0x5865f2,
  };
}

// ── DM conversation handler ─────────────────────────────────────────

export async function handlePollDM(
  client: BotClient,
  message: MessageCreatePayload,
): Promise<void> {
  const userId = message.author?.id;
  if (!userId) return;

  const session = getSession(userId);
  if (!session) return;

  const text = message.content.trim();
  const channelId = message.channel_id;

  // ── Global cancel check (works at every step) ──
  if (text.toLowerCase() === "cancel") {
    deleteSession(userId);
    await client.api.channels.createMessage(channelId, {
      content: "Poll creation cancelled.",
    });
    return;
  }

  switch (session.state) {
    // ── Step 1: collect question ──
    case "awaiting_question":
    case "editing_question": {
      if (!text || text.length > MAX_QUESTION_LENGTH) {
        await client.api.channels.createMessage(channelId, {
          content: `Please enter a question of up to **${MAX_QUESTION_LENGTH}** characters.`,
        });
        return;
      }
      if (session.state === "editing_question" && session.options) {
        // Only the title changes; keep the options they already entered.
        updateSession(userId, { question: text, state: "preview" });
        await sendPreview(client, channelId, text, session.options);
        return;
      }
      updateSession(userId, { question: text, state: "awaiting_options" });
      await client.api.channels.createMessage(channelId, {
        content:
          `Your poll question:\n> **${text}**\n\n` +
          "Now enter the poll options, separated by commas.\n" +
          "Example: `Cats, Dogs, Monkeys`\n\n" +
          "Type **cancel** at any time to cancel.",
      });
      break;
    }

    // ── Step 2: collect options ──
    case "awaiting_options":
    case "editing_options": {
      const options = text
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean);

      if (options.length < 2) {
        await client.api.channels.createMessage(channelId, {
          content:
            "You need at least **2** options. Please try again, separated by commas.",
        });
        return;
      }
      if (options.length > 10) {
        await client.api.channels.createMessage(channelId, {
          content:
            "Maximum of **10** options allowed (one per reaction emoji). Please try again with fewer options.",
        });
        return;
      }

      if (options.some((o) => o.length > MAX_OPTION_LENGTH)) {
        await client.api.channels.createMessage(channelId, {
          content: `Each option can be up to **${MAX_OPTION_LENGTH}** characters. Please try again.`,
        });
        return;
      }

      updateSession(userId, { options, state: "preview" });
      await sendPreview(client, channelId, session.question ?? "", options);
      break;
    }

    // ── Step 3: confirm or edit ──
    case "preview": {
      const lower = text.toLowerCase();

      if (lower === "1") {
        updateSession(userId, { state: "editing_question" });
        await client.api.channels.createMessage(channelId, {
          content: "Enter the new poll question/text, or **cancel** to cancel:",
        });
        return;
      }

      if (lower === "2") {
        updateSession(userId, { state: "editing_options" });
        await client.api.channels.createMessage(channelId, {
          content:
            "Enter the new poll options, separated by commas, or **cancel** to cancel:",
        });
        return;
      }

      if (lower === "3" || lower === "cancel") {
        deleteSession(userId);
        await client.api.channels.createMessage(channelId, {
          content: "Poll creation cancelled.",
        });
        return;
      }

      if (lower === "yes" || lower === "y") {
        // If we already know the guild, skip to channel selection
        if (session.guildId) {
          updateSession(userId, { state: "awaiting_channel" });
          await promptChannelSelection(
            client,
            channelId,
            session.guildId,
            userId,
          );
        } else {
          // Need to figure out which guild — list the bot's guilds
          updateSession(userId, { state: "awaiting_guild" });
          await promptGuildSelection(client, channelId, userId);
        }
        return;
      }

      await client.api.channels.createMessage(channelId, {
        content:
          "Please type **yes** to post, **1** to edit the title, **2** to edit the options, or **3** to cancel.",
      });
      break;
    }

    // ── Step 3b: pick guild ──
    case "awaiting_guild": {
      const guildId = pickFromList(session.guildChoices, text);
      if (!guildId) {
        await client.api.channels.createMessage(channelId, {
          content: "Invalid selection. Please enter the number of the server.",
        });
        return;
      }
      updateSession(userId, { guildId, state: "awaiting_channel" });
      await promptChannelSelection(client, channelId, guildId, userId);
      break;
    }

    // ── Step 4: pick channel ──
    case "awaiting_channel": {
      const targetId = pickFromList(session.channelChoices, text);
      if (!targetId || !session.guildId) {
        await client.api.channels.createMessage(channelId, {
          content: "Invalid selection. Please enter the number of the channel.",
        });
        return;
      }
      try {
        // Check again: permissions may have changed since the list was shown.
        const allowed = await getPostableChannels(
          client,
          session.guildId,
          userId,
        );
        if (!allowed.some((c) => c.id === targetId)) {
          await client.api.channels.createMessage(channelId, {
            content:
              "You can't post in that channel. Please pick another one, or type **cancel**.",
          });
          return;
        }
        await postPoll(client, userId, channelId, targetId, session);
      } catch (error) {
        console.error("Failed to post poll:", error);
        await client.api.channels.createMessage(channelId, {
          content: "Something went wrong posting the poll. Please try again.",
        });
      }
      break;
    }
  }
}

async function sendPreview(
  client: BotClient,
  channelId: string,
  question: string,
  options: string[],
) {
  await client.api.channels.createMessage(channelId, {
    content: "Here's a preview of your poll:",
    embeds: [buildPollEmbed(question, options)] as never[],
  });
  await client.api.channels.createMessage(channelId, {
    content:
      "Does this look good?\n" +
      "- Type **yes** to continue and select server channel\n" +
      "- Type **1** to edit the poll title\n" +
      "- Type **2** to edit the options\n" +
      "- Type **3** to cancel",
  });
}

// ── Helpers ─────────────────────────────────────────────────────────

function pickFromList(
  choices: string[] | undefined,
  text: string,
): string | undefined {
  return /^\d+$/.test(text) ? choices?.[Number(text) - 1] : undefined;
}

/** Channels in the server where this user could post a message themselves. */
async function getPostableChannels(
  client: BotClient,
  guildId: string,
  userId: string,
): Promise<GuildChannel[]> {
  const access = await getMemberAccess(client, guildId, userId);
  if (!access) return [];
  const channels = (await client.api.guilds.getChannels(
    guildId,
  )) as unknown as GuildChannel[];
  return channels.filter((c) => canPostInChannel(access, c));
}

async function promptGuildSelection(
  client: BotClient,
  dmChannelId: string,
  userId: string,
) {
  try {
    const botGuilds = (await client.api.users.getGuilds()) as unknown as {
      id: string;
      name: string;
    }[];
    // Only offer servers this user is actually in.
    const memberships = await Promise.all(
      botGuilds.map((g) => getMemberAccess(client, g.id, userId)),
    );
    const guilds = botGuilds.filter((_, i) => memberships[i] !== null);

    if (guilds.length === 0) {
      deleteSession(userId);
      await client.api.channels.createMessage(dmChannelId, {
        content: "We don't share any servers, so I can't post your poll.",
      });
      return;
    }
    if (guilds.length === 1) {
      // Auto-select the only guild
      const guild = guilds[0];
      updateSession(userId, { guildId: guild.id, state: "awaiting_channel" });
      await promptChannelSelection(client, dmChannelId, guild.id, userId);
      return;
    }
    updateSession(userId, { guildChoices: guilds.map((g) => g.id) });
    const list = guilds
      .map((g, i: number) => `**${i + 1}.** ${g.name}`)
      .join("\n");
    await client.api.channels.createMessage(dmChannelId, {
      content: `Which server should I post this poll in?\n\n${list}\n\nType the number of the server, or **cancel** to cancel.`,
    });
  } catch (error) {
    console.error("Failed to list guilds:", error);
    updateSession(userId, { state: "preview" });
    await client.api.channels.createMessage(dmChannelId, {
      content:
        "Something went wrong fetching servers. Type **yes** to try again.",
    });
  }
}

async function promptChannelSelection(
  client: BotClient,
  dmChannelId: string,
  guildId: string,
  userId: string,
) {
  try {
    const channels = await getPostableChannels(client, guildId, userId);

    if (channels.length === 0) {
      deleteSession(userId);
      await client.api.channels.createMessage(dmChannelId, {
        content:
          "There are no channels in that server where you can post, so I can't post your poll.",
      });
      return;
    }

    updateSession(userId, { channelChoices: channels.map((c) => c.id) });
    const list = channels
      .map((c, i: number) => `**${i + 1}.** #${c.name}`)
      .join("\n");

    await client.api.channels.createMessage(dmChannelId, {
      content: `Which channel should I post the poll in?\n\n${list}\n\nType the number of the channel, or **cancel** to cancel.`,
    });
  } catch (error) {
    console.error("Failed to list channels:", error);
    updateSession(userId, { state: "preview" });
    await client.api.channels.createMessage(dmChannelId, {
      content:
        "Something went wrong fetching channels. Type **yes** to try again.",
    });
  }
}

async function postPoll(
  client: BotClient,
  userId: string,
  dmChannelId: string,
  targetChannelId: string,
  session: { question?: string; options?: string[]; guildId?: string },
) {
  const question = session.question!;
  const options = session.options!;
  const guildId = session.guildId!;

  // Save to database
  const poll = await createPoll({
    question,
    options,
    guildId,
    channelId: targetChannelId,
    creatorId: userId,
  });

  // Post the poll message (embed only, no components)
  const embed = buildPollEmbed(question, options);

  const posted = (await client.api.channels.createMessage(targetChannelId, {
    embeds: [embed] as never[],
  })) as unknown as { id: string };

  // Store the message ID so we can update it later on votes
  if (posted?.id) {
    await setPollMessageId(poll.id, posted.id);

    // Add numbered reaction emojis for voting
    for (let i = 0; i < options.length; i++) {
      const emoji = NUMBER_EMOJIS[i];
      if (emoji) {
        try {
          await client.api.channels.addMessageReaction(
            targetChannelId,
            posted.id,
            encodeURIComponent(emoji),
          );
        } catch (error) {
          console.error(`Failed to add reaction ${emoji}:`, error);
        }
      }
    }
  }

  deleteSession(userId);

  await client.api.channels.createMessage(dmChannelId, {
    content: `Your poll has been posted! Check <#${targetChannelId}> to see it. To end voting, use \`!closepoll\` in that channel.`,
  });
}
