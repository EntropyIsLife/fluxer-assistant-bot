import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { askAi, type ChatMessage, stripThinking } from "../src/aiClient.js";
import { execute } from "../src/commands/prompt.js";
import {
  buildMessages,
  describeMessage,
  formatAnswer,
  MAX_CONTEXT_CHARS,
  moveQuoteAfterPrompt,
  stripCommand,
  stripFooter,
} from "../src/promptContext.js";
import { getQueueDenial, runQueued } from "../src/promptQueue.js";
import type { BotClient } from "../src/types/command.js";

// A stand-in for LM Studio.
let loaded = true;
let answer = "Hello!";
let asked: { model: string; messages: ChatMessage[] }[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    if (new URL(request.url).pathname === "/api/v1/models") {
      return Response.json({
        models: [
          { type: "embedding", loaded_instances: [{ id: "embedder" }] },
          { type: "llm", loaded_instances: [] },
          { type: "llm", loaded_instances: loaded ? [{ id: "mine" }] : [] },
        ],
      });
    }
    asked.push((await request.json()) as (typeof asked)[number]);
    return Response.json({
      choices: [{ message: { content: answer } }],
      usage: { prompt_tokens: 1200, completion_tokens: 34 },
    });
  },
});
const url = `http://127.0.0.1:${server.port}/v1`;
afterAll(() => {
  server.stop(true);
});
beforeEach(() => {
  loaded = true;
  answer = "Hello!";
  asked = [];
});

const person = (content: string, authorName = "Ann") => ({
  content,
  authorId: "1",
  authorName,
});
const bot = (content: string) => ({
  content,
  authorId: "99",
  authorName: "Bot",
});

test("uses the loaded chat model and hides its thinking", async () => {
  answer = "<think>hmm</think>\n\nHi";
  expect(await askAi([{ role: "user", content: "yo" }], url)).toEqual({
    text: "Hi",
    model: "mine",
    tokens: { input: 1200, output: 34 },
  });
  expect(asked[0]?.model).toBe("mine");
});

test("never asks for a model when none is loaded", async () => {
  loaded = false;
  await expect(askAi([], url)).rejects.toMatchObject({ reason: "no-model" });
  expect(asked).toHaveLength(0);
});

test("reports an unreachable AI as offline", async () => {
  await expect(askAi([], "http://127.0.0.1:9/v1")).rejects.toMatchObject({
    reason: "offline",
  });
});

test("stripThinking handles missing tags", () => {
  expect(stripThinking("a</think>b")).toBe("b");
  expect(stripThinking("b<think>cut off")).toBe("b");
  expect(stripThinking("plain")).toBe("plain");
});

test("stripCommand keeps line breaks and ordinary text", () => {
  expect(stripCommand("!prompt a\nb  c")).toBe("a\nb  c");
  expect(stripCommand("<@123> prompt hi")).toBe("hi");
  expect(stripCommand("! prompt hi")).toBe("hi");
  expect(stripCommand("prompt me later")).toBe("prompt me later");
  expect(stripCommand("!prompt")).toBe("");
});

test("builds alternating turns, oldest first", () => {
  const messages = buildMessages(
    "sys",
    [bot("A2"), person("!prompt Q2", "Bob"), person("Q1")],
    person("Q3"),
    "99",
  );
  expect(messages).toEqual([
    { role: "system", content: "sys" },
    { role: "user", content: "Ann: Q1\n\nBob: Q2" },
    { role: "assistant", content: "A2" },
    { role: "user", content: "Ann: Q3" },
  ]);
});

test("starts with a user turn and limits old messages", () => {
  const messages = buildMessages(
    "sys",
    [bot("x".repeat(MAX_CONTEXT_CHARS + 50)), person("dropped")],
    person("Q"),
    "99",
  );
  expect(messages.map((m) => m.role)).toEqual([
    "system",
    "user",
    "assistant",
    "user",
  ]);
  expect(JSON.stringify(messages)).not.toContain("dropped");
});

test("queue runs one job at a time and survives failures", async () => {
  let running = 0;
  let most = 0;
  const job = async () => {
    most = Math.max(most, ++running);
    await Bun.sleep(5);
    running--;
  };
  const failing = runQueued("a", async () => {
    await job();
    throw new Error("x");
  });
  const second = runQueued("b", job);
  expect(getQueueDenial("b")).toContain("still working");
  await expect(failing).rejects.toThrow("x");
  await second;
  expect(most).toBe(1);
  expect(getQueueDenial("b")).toContain("wait");
  expect(getQueueDenial("c")).toBeNull();
});

test("an unreachable AI gives a clear message without pings", async () => {
  const createMessage = mock(async (..._args: unknown[]) => undefined);
  const client = {
    api: { channels: { createMessage, showTyping: async () => undefined } },
  } as unknown as BotClient;
  await execute(
    client,
    {
      id: "m1",
      channel_id: "c1",
      content: "!prompt hi",
      author: { id: "offline-user" },
    },
    ["hi"],
  );
  expect(createMessage).toHaveBeenCalledTimes(1);
  expect(createMessage.mock.calls[0]?.[1]).toEqual({
    content: "The AI is offline right now. Please try again later.",
    allowed_mentions: { parse: [] },
  });
});

test("footer shows model and tokens, and is hidden from the AI", () => {
  const posted = formatAnswer({
    text: "Hi\nthere",
    model: "mine",
    tokens: { input: 1200, output: 34 },
  });
  expect(posted).toBe(
    "Hi\nthere\n\n-# Answered by: mine · 1,234 tokens (1,200 in, 34 out)",
  );
  expect(stripFooter(posted)).toBe("Hi\nthere");
  expect(formatAnswer({ text: "Hi", model: "mine" })).toBe(
    "Hi\n\n-# Answered by: mine",
  );
  const messages = buildMessages("sys", [bot(posted)], person("Q"), "99");
  expect(JSON.stringify(messages)).not.toContain("Answered by");
});

test("!prompt model looks up the model instead of asking the AI", async () => {
  const createMessage = mock(async (..._args: unknown[]) => undefined);
  const showTyping = mock(async () => undefined);
  const client = {
    api: { channels: { createMessage, showTyping } },
  } as unknown as BotClient;
  await execute(
    client,
    {
      id: "m1",
      channel_id: "c1",
      content: "!prompt model",
      author: { id: "model-user" },
    },
    ["model"],
  );
  // The test address is unreachable, so the lookup reports that.
  expect(createMessage.mock.calls[0]?.[1]).toMatchObject({
    content: "The AI is offline right now. Please try again later.",
  });
  expect(showTyping).not.toHaveBeenCalled();
  expect(getQueueDenial("model-user")).toBeNull();
});

test("reads quote boxes, forwards and attachments", () => {
  expect(describeMessage({ content: "plain" })).toBe("plain");
  expect(
    describeMessage({
      content: "Reminder",
      embeds: [{ author: { name: "Bob" }, description: "buy milk" }],
    }),
  ).toBe("Reminder\nBob\nbuy milk");
  for (const snapshot of [
    { content: "fwd" },
    { message: { content: "fwd" } },
  ]) {
    expect(
      describeMessage({ content: "", message_snapshots: [snapshot] }),
    ).toBe("[forwarded message]\nfwd");
  }
  expect(
    describeMessage({ content: "", attachments: [{ filename: "cat.png" }] }),
  ).toContain("cat.png");
});

test("quoted text above the command becomes part of the question", () => {
  const moved = moveQuoteAfterPrompt("> a\n> b\n!prompt is this true?", "!");
  expect(moved).toBe("!prompt > a\n> b\n\nis this true?");
  expect(stripCommand(moved)).toBe("> a\n> b\n\nis this true?");
  expect(moveQuoteAfterPrompt("> a\n\n!prompt", "!")).toBe("!prompt > a");
  for (const text of [
    "> a\nhello",
    "> a\n!purge 5",
    "> !prompt x",
    "!prompt x",
  ]) {
    expect(moveQuoteAfterPrompt(text, "!")).toBe(text);
  }
});

test("a reply looks up the bot's own ID with an address Fluxer accepts", async () => {
  const createMessage = mock(async (..._args: unknown[]) => undefined);
  const get = mock(async (_route: string) => ({ id: "99" }));
  const client = {
    rest: { get },
    api: {
      channels: {
        createMessage,
        showTyping: async () => undefined,
        getMessage: async () => ({
          content: "hello",
          author: { id: "7", username: "bob" },
        }),
      },
    },
  } as unknown as BotClient;
  await execute(
    client,
    {
      id: "m1",
      channel_id: "c1",
      content: "!prompt hi",
      author: { id: "reply-user" },
      message_reference: { type: 0, message_id: "m0" },
    },
    ["hi"],
  );
  expect(get.mock.calls[0]?.[0]).toBe("/users/@me");
  // It got past the reply and as far as the (unreachable) test AI.
  expect(createMessage.mock.calls[0]?.[1]).toMatchObject({
    content: "The AI is offline right now. Please try again later.",
  });
});
