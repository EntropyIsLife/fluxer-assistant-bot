import { getMemberAccess } from "./permissions.js";
import type { BotClient, MessageCreatePayload } from "./types/command.js";

/**
 * Commands only server admins may use. Checked before any command runs, so add
 * anything here that changes the server, deletes things or affects everyone.
 */
export const ADMIN_COMMANDS: ReadonlySet<string> = new Set([
  "addrole",
  "purge",
  "resetprefix",
  "setprefix",
  "stop",
  "sync",
  "syncstatus",
]);

/** Returns why the user may not run this command, or null if they may. */
export async function getCommandDenial(
  client: BotClient,
  message: MessageCreatePayload,
  commandName: string,
): Promise<string | null> {
  if (!ADMIN_COMMANDS.has(commandName)) return null;
  if (!message.guild_id) {
    return "That command is for server admins, so it only works in a server channel.";
  }
  if (!message.author?.id) return "Only server admins can use that command.";
  try {
    const access = await getMemberAccess(
      client,
      message.guild_id,
      message.author.id,
    );
    return access?.isAdmin ? null : "Only server admins can use that command.";
  } catch (error) {
    // If we can't tell, refuse.
    console.error("Failed to check admin permissions:", error);
    return "I couldn't check your permissions. Please try again later.";
  }
}
