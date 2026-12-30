import { beforeEach, expect, mock, test } from "bun:test";
import { mockModule } from "./mockModule.js";

const createPoll = mock(async (_input: unknown) => ({ id: "p1" }));
const setPollMessageId = mock(async () => undefined);
const findOpenPoll = mock(async (_filter: unknown): Promise<unknown> => null);
const closePoll = mock(async () => true);
const getVoteCounts = mock(async () => ({ counts: [2, 1], total: 3 }));
await mockModule("data/polls.js", {
  createPoll,
  setPollMessageId,
  findOpenPoll,
  closePoll,
  getVoteCounts,
});

const { handlePollDM } = await import("../src/pollDmHandler.js");
const { execute: closepoll } = await import("../src/commands/closepoll.js");
const { createSession, getSession, updateSession } = await import(
  "../src/pollSession.js"
);

import type { BotClient } from "../src/types/command.js";
import { createMessagePayload } from "./helpers.js";

const VIEW_SEND = String((1n << 10n) | (1n << 11n));
const SEND = String(1n << 11n);

function setup({ admin = false } = {}) {
  let announcementsLocked = true;
  const createMessage = mock(
    async (_channel: string, _body: { content?: string }) => ({ id: "m1" }),
  );
  const editMessage = mock(
    async (_c: string, _m: string, _body: unknown) => undefined,
  );
  const client = {
    api: {
      channels: {
        createMessage,
        editMessage,
        addMessageReaction: mock(async () => undefined),
      },
      users: {
        getGuilds: mock(async () => [
          { id: "g", name: "Mine" },
          { id: "other", name: "Secret" },
        ]),
      },
      guilds: {
        get: mock(async () => ({ owner_id: "owner" })),
        getRoles: mock(async () => [
          { id: "g", permissions: VIEW_SEND },
          { id: "admin", permissions: "8" },
        ]),
        getMember: mock(async (guildId: string) => {
          if (guildId !== "g")
            throw Object.assign(new Error("no"), { status: 404 });
          return { roles: admin ? ["admin"] : [] };
        }),
        getChannels: mock(async () => [
          {
            id: "news",
            name: "announcements",
            type: 5,
            permission_overwrites: announcementsLocked
              ? [{ id: "g", type: 0, allow: "0", deny: SEND }]
              : [],
          },
          { id: "voice", name: "Voice", type: 2 },
          { id: "general", name: "general", type: 0 },
          { id: "gaming", name: "gaming", type: 0 },
        ]),
      },
    },
  } as unknown as BotClient;
  const lastText = () => createMessage.mock.calls.at(-1)?.[1].content ?? "";
  return {
    client,
    createMessage,
    editMessage,
    lastText,
    unlock: () => {
      announcementsLocked = false;
    },
  };
}

const dm = (content: string) =>
  createMessagePayload({ channel_id: "dm", content });

function startPoll(guildId?: string) {
  createSession("user-1", guildId);
  updateSession("user-1", {
    question: "Q?",
    options: ["a", "b"],
    state: "preview",
  });
}

beforeEach(() => {
  mock.clearAllMocks();
});

test("members are only offered channels they can post in", async () => {
  const { client, lastText } = setup();
  startPoll("g");
  await handlePollDM(client, dm("yes"));
  expect(lastText()).toContain("**1.** #general");
  expect(lastText()).not.toContain("announcements");
  expect(lastText()).not.toContain("Voice");
});

test("admins are offered announcement channels too", async () => {
  const { client, lastText } = setup({ admin: true });
  startPoll("g");
  await handlePollDM(client, dm("yes"));
  expect(lastText()).toContain("**1.** #announcements");
});

test("servers the user is not in are never offered", async () => {
  const { client, createMessage } = setup();
  startPoll();
  await handlePollDM(client, dm("yes"));
  expect(getSession("user-1")?.guildId).toBe("g");
  expect(JSON.stringify(createMessage.mock.calls)).not.toContain("Secret");
});

test("a number means the channel that was shown, even if the list changes", async () => {
  const { client, unlock } = setup();
  startPoll("g");
  await handlePollDM(client, dm("yes"));
  unlock();
  await handlePollDM(client, dm("1"));
  expect(createPoll.mock.calls[0]?.[0]).toMatchObject({ channelId: "general" });
});

test("permission is checked again when posting", async () => {
  const { client, lastText } = setup();
  startPoll("g");
  updateSession("user-1", {
    state: "awaiting_channel",
    channelChoices: ["news"],
  });
  await handlePollDM(client, dm("1"));
  expect(createPoll).not.toHaveBeenCalled();
  expect(lastText()).toContain("can't post in that channel");
});

test("nonsense selections are rejected", async () => {
  const { client, lastText } = setup();
  startPoll("g");
  await handlePollDM(client, dm("yes"));
  for (const text of ["0", "99", "1abc", "general"]) {
    await handlePollDM(client, dm(text));
    expect(lastText()).toContain("Invalid selection");
  }
  expect(createPoll).not.toHaveBeenCalled();
});

const poll = {
  id: "p1",
  question: "Q?",
  options: ["a", "b"],
  channelId: "channel-1",
  messageId: "poll-msg",
};

test("closepoll limits members to their own polls", async () => {
  const { client, lastText } = setup();
  await closepoll(client, createMessagePayload({ guild_id: "g" }), []);
  expect(findOpenPoll).toHaveBeenCalledWith({
    channelId: "channel-1",
    creatorId: "user-1",
  });
  expect(closePoll).not.toHaveBeenCalled();
  expect(lastText()).toContain("couldn't find an open poll");
});

test("closepoll lets admins close any poll and shows final results", async () => {
  const { client, editMessage, lastText } = setup({ admin: true });
  findOpenPoll.mockResolvedValueOnce(poll);
  await closepoll(
    client,
    createMessagePayload({
      guild_id: "g",
      message_reference: { message_id: "poll-msg" },
    }),
    [],
  );
  expect(findOpenPoll).toHaveBeenCalledWith({
    channelId: "channel-1",
    messageId: "poll-msg",
  });
  expect(closePoll).toHaveBeenCalledWith("p1");
  expect(JSON.stringify(editMessage.mock.calls[0])).toContain(
    "Poll closed. Total votes: 3",
  );
  expect(lastText()).toContain("Poll closed");
});

test("closepoll still closes if the poll message was deleted", async () => {
  const { client, editMessage, lastText } = setup({ admin: true });
  findOpenPoll.mockResolvedValueOnce(poll);
  editMessage.mockRejectedValueOnce(new Error("gone"));
  await closepoll(client, createMessagePayload({ guild_id: "g" }), []);
  expect(lastText()).toContain("Poll closed");
});

test("editing the title keeps the options", async () => {
  const { client } = setup();
  startPoll("g");
  await handlePollDM(client, dm("1"));
  await handlePollDM(client, dm("New title"));
  expect(getSession("user-1")).toMatchObject({
    question: "New title",
    options: ["a", "b"],
    state: "preview",
  });
});

test("questions and options that are too long are refused", async () => {
  const { client, lastText } = setup();
  createSession("user-1", "g");
  await handlePollDM(client, dm("x".repeat(251)));
  expect(lastText()).toContain("up to **250**");
  await handlePollDM(client, dm("Q?"));
  await handlePollDM(client, dm(`a, ${"x".repeat(201)}`));
  expect(lastText()).toContain("up to **200**");
  expect(getSession("user-1")?.state).toBe("awaiting_options");
});
