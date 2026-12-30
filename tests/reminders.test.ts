import { beforeEach, expect, mock, test } from "bun:test";
import { mockModule } from "./mockModule.js";

type Row = Record<string, unknown>;
const createReminder = mock(async (_input: Row) => ({ id: 7 }));
const getUserReminders = mock(async (): Promise<Row[]> => []);
const getChannelReminders = mock(async (): Promise<Row[]> => []);
const cancelChannelReminder = mock(
  async (_id: number, _guild: string, _user?: string) => true,
);
const getDueReminders = mock(async (): Promise<Row[]> => []);
const markReminderFired = mock(async (_id: number) => undefined);
await mockModule("data/reminders.js", {
  createReminder,
  getUserReminders,
  getChannelReminders,
  cancelChannelReminder,
  cancelReminder: mock(async () => null),
  getDueReminders,
  markReminderFired,
});

const { execute } = await import("../src/commands/remind.js");
const { execute: remindme } = await import("../src/commands/remindme.js");
const { processDueReminders } = await import("../src/reminderScheduler.js");
const { parseLeadingTime } = await import("../src/parseTime.js");

import type { BotClient } from "../src/types/command.js";
import { createMessagePayload } from "./helpers.js";

const fail = (status?: number) =>
  Object.assign(new Error(`status ${status}`), { status });

function setup({ admin = false } = {}) {
  const createMessage = mock(
    async (_channel: string, _body: Row): Promise<unknown> => ({ id: "m" }),
  );
  const getMessage = mock(
    async (): Promise<unknown> => ({
      content: "pizza at 8? <@99>",
      attachments: [],
      author: { username: "sam", global_name: "Sam" },
    }),
  );
  const client = {
    api: {
      channels: { createMessage, getMessage },
      users: { createDM: mock(async () => ({ id: "dm" })) },
      guilds: {
        get: async () => ({ owner_id: "owner" }),
        getRoles: async () => [
          { id: "g", permissions: "3072" },
          { id: "admin", permissions: "8" },
        ],
        getMember: async () => ({ roles: admin ? ["admin"] : [] }),
      },
    },
  } as unknown as BotClient;
  const last = () => createMessage.mock.calls.at(-1)?.[1] as Row;
  return { client, createMessage, getMessage, last };
}

const run = (client: BotClient, text: string, extra = {}) =>
  execute(
    client,
    createMessagePayload({ guild_id: "g", ...extra }),
    text ? text.split(/\s+/) : [],
  );
const due = (extra: Row = {}): Row => ({
  id: 1,
  userId: "user-1",
  channelId: "c",
  guildId: "g",
  message: "bring chips",
  inChannel: true,
  quotedMessageId: null,
  ...extra,
});

beforeEach(() => {
  mock.clearAllMocks();
});

test("time is only read from the start of the text", () => {
  const h = 3_600_000;
  expect(parseLeadingTime("2h buy 3 sandwiches")).toEqual({
    durationMs: 2 * h,
    rest: "buy 3 sandwiches",
  });
  expect(parseLeadingTime("2h 3 sandwiches")?.rest).toBe("3 sandwiches");
  expect(parseLeadingTime("1d12h go")?.durationMs).toBe(36 * h);
  expect(parseLeadingTime("2 hours 30 minutes go")).toEqual({
    durationMs: 2.5 * h,
    rest: "go",
  });
  for (const t of ["45 secs", "45 sec", "45 seconds", "45s"]) {
    expect(parseLeadingTime(t)?.durationMs).toBe(45_000);
  }
  expect(parseLeadingTime("3 hrs")?.durationMs).toBe(3 * h);
  expect(parseLeadingTime("5 mins")?.durationMs).toBe(300_000);
  expect(parseLeadingTime("buy milk 2h")).toBeNull();
  expect(parseLeadingTime("5 members")).toBeNull();
});

test("remind saves a channel reminder", async () => {
  const { client, last } = setup();
  await run(client, "2h bring chips");
  expect(createReminder.mock.calls[0]?.[0]).toMatchObject({
    userId: "user-1",
    channelId: "channel-1",
    guildId: "g",
    message: "bring chips",
    inChannel: true,
  });
  expect(last().content).toContain("!remind cancel 7");
});

test("a reply is quoted, and then the message is optional", async () => {
  const { client } = setup();
  await run(client, "2h", { message_reference: { type: 0, message_id: "q" } });
  expect(createReminder.mock.calls[0]?.[0]).toMatchObject({
    message: "",
    quotedMessageId: "q",
  });
});

test("bad input is refused", async () => {
  const { client } = setup();
  for (const text of ["", "chips", "2h", "5s hi", "60w hi"]) {
    await run(client, text);
  }
  await run(client, `2h ${"x".repeat(513)}`);
  await run(client, "2h hi", { guild_id: undefined });
  expect(createReminder).not.toHaveBeenCalled();
});

test("members cancel their own, admins cancel any", async () => {
  await run(setup().client, "cancel 7");
  expect(cancelChannelReminder).toHaveBeenLastCalledWith(7, "g", "user-1");
  await run(setup({ admin: true }).client, "cancel #7");
  expect(cancelChannelReminder).toHaveBeenLastCalledWith(7, "g", undefined);
});

test("a due reminder posts in the channel with the quote", async () => {
  const { client, createMessage, last } = setup();
  getDueReminders.mockResolvedValueOnce([due({ quotedMessageId: "q" })]);
  await processDueReminders(client);
  expect(createMessage).toHaveBeenCalledTimes(1);
  expect(createMessage.mock.calls[0]?.[0]).toBe("c");
  expect(last()).toMatchObject({
    content: "⏰ **Reminder** from <@user-1>\nbring chips",
    allowed_mentions: { parse: ["users"] },
    message_reference: { message_id: "q" },
    embeds: [{ author: { name: "Sam" }, description: "pizza at 8? <@99>" }],
  });
  expect(markReminderFired).toHaveBeenCalledWith(1);
});

test("only admins can ping roles or everyone", async () => {
  const { client, last } = setup({ admin: true });
  getDueReminders.mockResolvedValueOnce([due()]);
  await processDueReminders(client);
  expect(last().allowed_mentions).toEqual({
    parse: ["users", "roles", "everyone"],
  });
  expect(last().embeds).toBeUndefined();
});

test("a deleted quote still sends the reminder", async () => {
  const { client, getMessage, last } = setup();
  getMessage.mockRejectedValueOnce(fail(404));
  getDueReminders.mockResolvedValueOnce([due({ quotedMessageId: "q" })]);
  await processDueReminders(client);
  expect(JSON.stringify(last().embeds)).toContain("no longer available");
  expect(last().message_reference).toBeUndefined();
  expect(markReminderFired).toHaveBeenCalledWith(1);
});

test("reminders are kept for later while Fluxer is down", async () => {
  for (const inChannel of [true, false]) {
    for (const status of [undefined, 502]) {
      const { client, createMessage } = setup();
      createMessage.mockRejectedValue(fail(status));
      getDueReminders.mockResolvedValueOnce([due({ inChannel })]);
      await processDueReminders(client);
    }
  }
  expect(markReminderFired).not.toHaveBeenCalled();
});

test("reminders for a deleted channel are dropped", async () => {
  const { client, createMessage } = setup();
  createMessage.mockRejectedValue(fail(404));
  getDueReminders.mockResolvedValueOnce([due()]);
  await processDueReminders(client);
  expect(markReminderFired).toHaveBeenCalledWith(1);
});

test("remindme reminders still go to DMs", async () => {
  const { client, createMessage } = setup();
  getDueReminders.mockResolvedValueOnce([due({ inChannel: false })]);
  await processDueReminders(client);
  expect(createMessage.mock.calls[0]?.[0]).toBe("dm");
});

test("overlapping rounds never send twice", async () => {
  const { client, createMessage } = setup();
  getDueReminders.mockResolvedValue([due()]);
  await Promise.all([processDueReminders(client), processDueReminders(client)]);
  expect(createMessage).toHaveBeenCalledTimes(1);
});

test("remindme reads the time only from the start and never pings", async () => {
  const { client, last } = setup();
  const send = (text: string) =>
    remindme(client, createMessagePayload(), text.split(" "));
  const before = Date.now();
  await send("2h buy 3 sandwiches @everyone");
  const saved = createReminder.mock.calls[0]?.[0] as Row;
  expect(saved.message).toBe("buy 3 sandwiches @everyone");
  const ms = (saved.remindAt as Date).getTime() - before;
  expect(Math.round(ms / 1000)).toBe(7200);
  expect(last().allowed_mentions).toEqual({ parse: [] });
  await send("buy milk 2h");
  expect(createReminder).toHaveBeenCalledTimes(1);
  expect(last().content).toContain("Put the time first");
});
