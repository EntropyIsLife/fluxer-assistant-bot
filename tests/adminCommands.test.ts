import { beforeEach, expect, mock, test } from "bun:test";
import { mockModule } from "./mockModule.js";

const recordCommandInvocation = mock(async () => undefined);
const ran: string[] = [];
const fakeCommand = (name: string) => ({
  name,
  execute: async () => {
    ran.push(name);
  },
});
const ADMIN_ONLY = [
  "addrole",
  "purge",
  "resetprefix",
  "setprefix",
  "stop",
  "sync",
  "syncstatus",
];
const OPEN = ["ping", "poll", "closepoll", "help"];

const { ADMIN_COMMANDS, getCommandDenial } = await import(
  "../src/adminCommands.js"
);
const { loadCommands } = await import("../src/commandLoader.js");
const realCommands = await loadCommands();

await mockModule("commandLoader.js", {
  loadCommands: async () =>
    new Map([...ADMIN_ONLY, ...OPEN].map((n) => [n, fakeCommand(n)])),
});
await mockModule("data/commandInvocations.js", {
  recordCommandInvocation,
});
await mockModule("data/guildSettings.js", {
  getGuildPrefix: async () => null,
  setGuildPrefix: async () => undefined,
  clearGuildPrefix: async () => undefined,
});
const { registerHandlers } = await import("../src/handlers.js");

import type { BotClient } from "../src/types/command.js";
import { createMessagePayload } from "./helpers.js";

function setup(member: "admin" | "plain" | "outage") {
  const createMessage = mock(
    async (_channel: string, _body: { content: string }) => undefined,
  );
  const listeners = new Map<string, (event: unknown) => Promise<void>>();
  const client = {
    on: (name: string, fn: (event: unknown) => Promise<void>) =>
      listeners.set(name, fn),
    once: () => undefined,
    api: {
      channels: { createMessage },
      guilds: {
        get: async () => ({ owner_id: "owner" }),
        getRoles: async () => [
          { id: "g", permissions: "3072" },
          { id: "admin", permissions: "8" },
        ],
        getMember: async () => {
          if (member === "outage") throw new Error("boom");
          return { roles: member === "admin" ? ["admin"] : [] };
        },
      },
    },
  } as unknown as BotClient;
  const send = async (content: string, guild_id: string | undefined = "g") => {
    await listeners.get("MESSAGE_CREATE")?.({
      data: createMessagePayload({ content, guild_id }),
    });
  };
  return { client, createMessage, send };
}

beforeEach(() => {
  ran.length = 0;
  mock.clearAllMocks();
});

test("the admin list matches real commands", () => {
  expect([...ADMIN_COMMANDS].sort()).toEqual(ADMIN_ONLY);
  for (const name of ADMIN_COMMANDS) expect(realCommands.has(name)).toBe(true);
});

test("non-admins cannot run any admin command", async () => {
  const { client, createMessage, send } = setup("plain");
  await registerHandlers(client);
  for (const name of ADMIN_ONLY) await send(`!${name} all`);
  expect(ran).toEqual([]);
  expect(createMessage).toHaveBeenCalledTimes(ADMIN_ONLY.length);
  expect(createMessage.mock.calls[0]?.[1].content).toContain(
    "Only server admins",
  );
});

test("admins can run them, and everyone can run the rest", async () => {
  const admin = setup("admin");
  await registerHandlers(admin.client);
  for (const name of ADMIN_ONLY) await admin.send(`!${name}`);
  expect(ran).toEqual(ADMIN_ONLY);

  ran.length = 0;
  const plain = setup("plain");
  await registerHandlers(plain.client);
  for (const name of OPEN) await plain.send(`!${name}`);
  expect(ran).toEqual(OPEN);
});

test("admin commands are refused in DMs and when the check fails", async () => {
  const { client } = setup("admin");
  const dm = createMessagePayload({ guild_id: undefined });
  expect(await getCommandDenial(client, dm, "stop")).toContain(
    "server channel",
  );
  const outage = setup("outage");
  const message = createMessagePayload({ guild_id: "g" });
  expect(await getCommandDenial(outage.client, message, "purge")).toContain(
    "couldn't check",
  );
});
