import type { BotClient, MessageCreatePayload } from "./types/command.js";

const ADMINISTRATOR_BIT = 1n << 3n;

export async function isGuildAdmin(
  client: BotClient,
  message: MessageCreatePayload,
): Promise<boolean> {
  const guildId = message.guild_id;
  const userId = message.author?.id;

  if (!guildId || !userId) return false;
  let guild: Awaited<ReturnType<BotClient["api"]["guilds"]["get"]>>;
  let roles: Awaited<ReturnType<BotClient["api"]["guilds"]["getRoles"]>>;

  try {
    guild = await client.api.guilds.get(guildId);
    roles = await client.api.guilds.getRoles(guildId);
  } catch (error) {
    console.error("Failed to fetch guild permissions:", error);
    return false;
  }

  if (guild.owner_id === userId) return true;

  const memberRoleIds = message.member?.roles;
  if (!memberRoleIds || memberRoleIds.length === 0) return false;

  const roleIds = new Set([guildId, ...memberRoleIds]);

  let permissions = 0n;
  for (const role of roles) {
    if (!roleIds.has(role.id)) continue;
    if (!role.permissions) continue;
    try {
      const raw = role.permissions;
      const parsed =
        typeof raw === "string" || typeof raw === "number" ? BigInt(raw) : 0n;
      permissions |= parsed;
    } catch (error) {
      console.error("Failed to parse role permissions:", error);
    }
  }

  return (permissions & ADMINISTRATOR_BIT) === ADMINISTRATOR_BIT;
}

const VIEW_CHANNEL_BIT = 1n << 10n;
const SEND_MESSAGES_BIT = 1n << 11n;

/** Text and announcement channels: the ones a normal message can go in. */
const POSTABLE_CHANNEL_TYPES = new Set([0, 5]);

export interface MemberAccess {
  guildId: string;
  userId: string;
  roleIds: Set<string>;
  permissions: bigint;
  isAdmin: boolean;
  timedOut: boolean;
}

export interface GuildChannel {
  id: string;
  name: string;
  type: number;
  permission_overwrites?: {
    id: string;
    type: number;
    allow: string;
    deny: string;
  }[];
}

function isNotFound(error: unknown): boolean {
  return (error as { status?: number } | null)?.status === 404;
}

/**
 * Looks up what a user may do in a server.
 * Returns null if they are not a member. Throws if the lookup itself fails, so
 * callers never mistake an outage for permission.
 */
export async function getMemberAccess(
  client: BotClient,
  guildId: string,
  userId: string,
): Promise<MemberAccess | null> {
  let member: {
    roles: string[];
    communication_disabled_until?: string | null;
  };
  try {
    member = await client.api.guilds.getMember(guildId, userId);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  const guild = await client.api.guilds.get(guildId);
  const roles = await client.api.guilds.getRoles(guildId);

  // The @everyone role has the same ID as the server.
  const roleIds = new Set([guildId, ...member.roles]);
  let permissions = 0n;
  for (const role of roles) {
    if (roleIds.has(role.id)) permissions |= BigInt(role.permissions);
  }
  const mutedUntil = member.communication_disabled_until;
  return {
    guildId,
    userId,
    roleIds,
    permissions,
    isAdmin:
      guild.owner_id === userId || (permissions & ADMINISTRATOR_BIT) !== 0n,
    timedOut: !!mutedUntil && Date.parse(mutedUntil) > Date.now(),
  };
}

/** Whether the member could post a message in this channel themselves. */
export function canPostInChannel(
  access: MemberAccess,
  channel: GuildChannel,
): boolean {
  if (!POSTABLE_CHANNEL_TYPES.has(channel.type)) return false;
  if (access.isAdmin) return true;
  if (access.timedOut) return false;

  // Channel overrides apply in order: @everyone, then roles together, then member.
  const overwrites = channel.permission_overwrites ?? [];
  const everyone = overwrites.filter((o) => o.id === access.guildId);
  const roles = overwrites.filter(
    (o) => o.type === 0 && o.id !== access.guildId && access.roleIds.has(o.id),
  );
  const member = overwrites.filter(
    (o) => o.type === 1 && o.id === access.userId,
  );

  let permissions = access.permissions;
  for (const group of [everyone, roles, member]) {
    let allow = 0n;
    let deny = 0n;
    for (const overwrite of group) {
      allow |= BigInt(overwrite.allow);
      deny |= BigInt(overwrite.deny);
    }
    permissions = (permissions & ~deny) | allow;
  }
  const needed = VIEW_CHANNEL_BIT | SEND_MESSAGES_BIT;
  return (permissions & needed) === needed;
}
