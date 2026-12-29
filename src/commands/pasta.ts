import {
  addPasta,
  countPastas,
  findPasta,
  getRandomPasta,
  listPastas,
  removePasta,
} from "../data/pastas.js";
import { getMemberAccess } from "../permissions.js";
import type { Command } from "../types/command.js";

const MAX_PASTA_LENGTH = 10_000;
const MAX_PASTAS = 1000;
const PAGE_SIZE = 15;

export const name: Command["name"] = "pasta";

const USAGE =
  "**Usage:**\n" +
  "`!pasta` — Post a random copypasta from this server's list\n" +
  "Reply to a message with `!pasta add` — Save it to the list\n" +
  "`!pasta list` — See what's saved\n" +
  "`!pasta remove <id>` — Remove one";

export const execute: Command["execute"] = async (
  client,
  message,
  args,
): Promise<void> => {
  const userId = message.author?.id;
  if (!userId) return;
  // Saved text must never ping anyone.
  const say = (content: string) =>
    client.api.channels.createMessage(message.channel_id, {
      content,
      allowed_mentions: { parse: [] },
    });

  const guildId = message.guild_id;
  if (!guildId) {
    await say("Each server has its own copypastas, so use `!pasta` in one.");
    return;
  }

  try {
    switch (args[0]?.toLowerCase()) {
      case undefined: {
        const pasta = await getRandomPasta(guildId);
        if (!pasta) {
          await say(
            "There are no copypastas yet. Reply to a message with `!pasta add` to save the first one!",
          );
          return;
        }
        await say(pasta.content);
        try {
          await client.api.channels.deleteMessage(
            message.channel_id,
            message.id,
          );
        } catch {
          // Bot may lack Manage Messages permission — silently ignore
        }
        return;
      }

      case "add": {
        // Type 0 (or missing) is a normal reply; other types are forwards.
        const reference = message.message_reference;
        if (!reference?.message_id || reference.type) {
          await say("Reply to the message you want to save with `!pasta add`.");
          return;
        }
        const original = await client.api.channels.getMessage(
          message.channel_id,
          reference.message_id,
        );
        const content = original.content.trim();
        if (!content) {
          await say("That message has no text to save.");
          return;
        }
        if (content.length > MAX_PASTA_LENGTH) {
          await say(
            `That's too long to save (max ${MAX_PASTA_LENGTH} characters).`,
          );
          return;
        }
        const existing = await findPasta(guildId, content);
        if (existing) {
          await say(`That one is already saved as **#${existing.id}**.`);
          return;
        }
        if ((await countPastas(guildId)) >= MAX_PASTAS) {
          await say(`The list is full (max ${MAX_PASTAS}). Remove some first.`);
          return;
        }
        const pasta = await addPasta({ guildId, content, addedBy: userId });
        await say(
          `Saved as **#${pasta.id}**. To undo: \`!pasta remove ${pasta.id}\``,
        );
        return;
      }

      case "list": {
        const total = await countPastas(guildId);
        if (total === 0) {
          await say(
            "There are no copypastas yet. Reply to a message with `!pasta add` to save one.",
          );
          return;
        }
        const pages = Math.ceil(total / PAGE_SIZE);
        const asked = /^\d{1,6}$/.test(args[1] ?? "") ? Number(args[1]) : 1;
        const page = Math.min(Math.max(asked, 1), pages);
        const lines = (await listPastas(guildId, page, PAGE_SIZE)).map((p) => {
          const text = p.content.replace(/[\s`*_~|>#]+/g, " ").trim();
          const preview = text.length > 60 ? `${text.slice(0, 57)}...` : text;
          return `**#${p.id}** ${preview} (by <@${p.addedBy}>)`;
        });
        const more =
          page < pages ? `\n\nNext page: \`!pasta list ${page + 1}\`` : "";
        await say(
          `**Copypastas** (${total} saved, page ${page} of ${pages})\n\n${lines.join("\n")}${more}`,
        );
        return;
      }

      case "remove": {
        const id = /^#?(\d{1,9})$/.exec(args[1] ?? "")?.[1];
        if (!id) {
          await say("Which one? Use `!pasta list` to find its ID.");
          return;
        }
        let isAdmin = false;
        try {
          const access = await getMemberAccess(client, guildId, userId);
          isAdmin = access?.isAdmin ?? false;
        } catch (error) {
          // They can still remove their own.
          console.error("Failed to check admin permissions:", error);
        }
        const removed = await removePasta(
          Number(id),
          guildId,
          isAdmin ? undefined : userId,
        );
        await say(
          removed
            ? `Removed copypasta **#${id}**.`
            : "I couldn't find one with that ID that you can remove. You can remove ones you added, and admins can remove any.",
        );
        return;
      }

      default:
        await say(USAGE);
    }
  } catch (error) {
    console.error("Failed to run pasta command:", error);
    await say("Something went wrong. Please try again later.");
  }
};
