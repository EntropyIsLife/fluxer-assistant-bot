import { expect, mock, test } from "bun:test";
import {
  canPostInChannel,
  type GuildChannel,
  getMemberAccess,
  type MemberAccess,
} from "../src/permissions.js";
import type { BotClient } from "../src/types/command.js";

const VIEW = 1n << 10n;
const SEND = 1n << 11n;
const ADMIN = 1n << 3n;

const access = (overrides: Partial<MemberAccess> = {}): MemberAccess => ({
  guildId: "g",
  userId: "u",
  roleIds: new Set(["g", "r1", "r2"]),
  permissions: VIEW | SEND,
  isAdmin: false,
  timedOut: false,
  ...overrides,
});
const ow = (id: string, type: number, allow: bigint, deny: bigint) => ({
  id,
  type,
  allow: String(allow),
  deny: String(deny),
});
const channel = (
  permission_overwrites: GuildChannel["permission_overwrites"] = [],
  type = 0,
): GuildChannel => ({ id: "c", name: "c", type, permission_overwrites });

test("members can post where nothing denies it", () => {
  expect(canPostInChannel(access(), channel())).toBe(true);
  expect(canPostInChannel(access(), channel([], 5))).toBe(true);
});

test("only text and announcement channels count", () => {
  for (const type of [2, 4, 15]) {
    expect(canPostInChannel(access({ isAdmin: true }), channel([], type))).toBe(
      false,
    );
  }
});

test("both view and send are required", () => {
  expect(canPostInChannel(access({ permissions: VIEW }), channel())).toBe(
    false,
  );
  expect(canPostInChannel(access({ permissions: SEND }), channel())).toBe(
    false,
  );
});

test("channel overrides apply in order: everyone, roles, member", () => {
  const everyoneDenied = ow("g", 0, 0n, SEND);
  expect(canPostInChannel(access(), channel([everyoneDenied]))).toBe(false);
  expect(
    canPostInChannel(
      access(),
      channel([ow("r1", 0, SEND, 0n), everyoneDenied]),
    ),
  ).toBe(true);
  // Among roles, an allow beats a deny.
  expect(
    canPostInChannel(
      access(),
      channel([ow("r1", 0, SEND, 0n), ow("r2", 0, 0n, SEND)]),
    ),
  ).toBe(true);
  expect(
    canPostInChannel(
      access(),
      channel([ow("u", 1, 0n, SEND), ow("r1", 0, SEND, 0n)]),
    ),
  ).toBe(false);
});

test("overrides for other roles and members are ignored", () => {
  expect(
    canPostInChannel(
      access(),
      channel([ow("other", 0, 0n, SEND), ow("someone", 1, 0n, SEND)]),
    ),
  ).toBe(true);
});

test("admins bypass overrides, timed-out members cannot post", () => {
  const denied = channel([ow("g", 0, 0n, VIEW | SEND)]);
  expect(canPostInChannel(access({ isAdmin: true }), denied)).toBe(true);
  expect(canPostInChannel(access({ timedOut: true }), channel())).toBe(false);
});

function lookupClient(getMember: () => Promise<unknown>, ownerId = "owner") {
  return {
    api: {
      guilds: {
        getMember: mock(getMember),
        get: mock(async () => ({ owner_id: ownerId })),
        getRoles: mock(async () => [
          { id: "g", permissions: String(VIEW) },
          { id: "mod", permissions: String(ADMIN) },
          { id: "unrelated", permissions: String(SEND) },
        ]),
      },
    },
  } as unknown as BotClient;
}

test("getMemberAccess combines only the member's roles", async () => {
  const plain = await getMemberAccess(
    lookupClient(async () => ({ roles: [] })),
    "g",
    "u",
  );
  expect(plain?.permissions).toBe(VIEW);
  expect(plain?.isAdmin).toBe(false);
  const mod = await getMemberAccess(
    lookupClient(async () => ({ roles: ["mod"] })),
    "g",
    "u",
  );
  expect(mod?.isAdmin).toBe(true);
  const owner = await getMemberAccess(
    lookupClient(async () => ({ roles: [] }), "u"),
    "g",
    "u",
  );
  expect(owner?.isAdmin).toBe(true);
});

test("getMemberAccess returns null for non-members but throws on outages", async () => {
  const missing = lookupClient(async () => {
    throw Object.assign(new Error("unknown member"), { status: 404 });
  });
  expect(await getMemberAccess(missing, "g", "u")).toBeNull();
  const outage = lookupClient(async () => {
    throw Object.assign(new Error("boom"), { status: 500 });
  });
  await expect(getMemberAccess(outage, "g", "u")).rejects.toThrow("boom");
});
