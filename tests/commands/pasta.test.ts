import { beforeEach, expect, mock, test } from "bun:test";
import { mockModule } from "../mockModule.js";

type Row = { id: number; content: string; addedBy: string };
const addPasta = mock(async (_input: unknown) => ({ id: 5 }));
const findPasta = mock(async (): Promise<Row | null> => null);
const countPastas = mock(async () => 0);
const getRandomPasta = mock(async (): Promise<Row | null> => null);
const listPastas = mock(async (): Promise<Row[]> => []);
const removePasta = mock(
  async (_id: number, _guild: string, _by?: string) => true,
);
await mockModule("data/pastas.js", {
  addPasta,
  findPasta,
  countPastas,
  getRandomPasta,
  listPastas,
  removePasta,
});

const { execute } = await import("../../src/commands/pasta.js");

import type { BotClient } from "../../src/types/command.js";
import { createMessagePayload } from "../helpers.js";

type Body = { content: string; allowed_mentions?: unknown };

function setup({ admin = false, original = "navy seal @everyone" } = {}) {
  const createMessage = mock(async (_c: string, _b: Body) => undefined);
  const deleteMessage = mock(async () => undefined);
  const client = {
    api: {
      channels: {
        createMessage,
        deleteMessage,
        getMessage: mock(async () => ({ content: original })),
      },
      guilds: {
        get: async () => ({ owner_id: "owner" }),
        getRoles: async () => [{ id: "admin", permissions: "8" }],
        getMember: async () => ({ roles: admin ? ["admin"] : [] }),
      },
    },
  } as unknown as BotClient;
  const run = (text: string, extra = {}) =>
    execute(
      client,
      createMessagePayload({ id: "cmd", guild_id: "g", ...extra }),
      text ? text.split(" ") : [],
    );
  const last = () => createMessage.mock.calls.at(-1)?.[1] as Body;
  return { run, last, createMessage, deleteMessage };
}
const reply = { message_reference: { type: 0, message_id: "m" } };

beforeEach(() => {
  mock.clearAllMocks();
});

test("posts a random one without pinging, and tidies up the command", async () => {
  const { run, last, deleteMessage } = setup();
  getRandomPasta.mockResolvedValueOnce({
    id: 1,
    content: "hi @everyone",
    addedBy: "x",
  });
  await run("");
  expect(last()).toEqual({
    content: "hi @everyone",
    allowed_mentions: { parse: [] },
  });
  expect(deleteMessage).toHaveBeenCalled();
});

test("an empty list explains how to add one", async () => {
  const { run, last, deleteMessage } = setup();
  await run("");
  expect(last().content).toContain("!pasta add");
  expect(deleteMessage).not.toHaveBeenCalled();
});

test("add saves the replied-to message", async () => {
  const { run, last } = setup();
  await run("add", reply);
  expect(addPasta).toHaveBeenCalledWith({
    guildId: "g",
    content: "navy seal @everyone",
    addedBy: "user-1",
  });
  expect(last().content).toContain("#5");
});

test("add refuses missing replies, forwards, no text, long text and duplicates", async () => {
  await setup().run("add");
  await setup().run("add", {
    message_reference: { type: 1, message_id: "m" },
  });
  await setup({ original: "  " }).run("add", reply);
  await setup({ original: "x".repeat(10_001) }).run("add", reply);
  findPasta.mockResolvedValueOnce({ id: 3, content: "x", addedBy: "y" });
  const duplicate = setup();
  await duplicate.run("add", reply);
  expect(duplicate.last().content).toContain("already saved as **#3**");
  expect(addPasta).not.toHaveBeenCalled();
});

test("list shows IDs and stays within its pages", async () => {
  const { run, last } = setup();
  countPastas.mockResolvedValueOnce(20);
  listPastas.mockResolvedValueOnce([
    { id: 9, content: `**long**\n${"y".repeat(100)}`, addedBy: "z" },
  ]);
  await run("list 99");
  expect(listPastas).toHaveBeenCalledWith("g", 2, 15);
  expect(last().content).toContain("page 2 of 2");
  expect(last().content).toContain("**#9** long yyy");
});

test("members remove their own, admins remove any", async () => {
  await setup().run("remove 5");
  expect(removePasta).toHaveBeenLastCalledWith(5, "g", "user-1");
  await setup({ admin: true }).run("remove #5");
  expect(removePasta).toHaveBeenLastCalledWith(5, "g", undefined);
});

test("only works in a server", async () => {
  const { run, last } = setup();
  await run("", { guild_id: undefined });
  expect(last().content).toContain("Each server has its own");
});
