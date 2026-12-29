import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import {
  type ChatMessage,
  complete,
  getLoadedModel,
  stripThinking,
} from "../src/aiClient.js";
import { execute } from "../src/commands/prompt.js";
import { answerPrompt } from "../src/promptAnswer.js";
import {
  buildMessages,
  describeMessage,
  formatAnswer,
  MAX_CONTEXT_CHARS,
  moveQuoteAfterPrompt,
  stripCommand,
  stripFooter,
} from "../src/promptContext.js";
import { findImages, loadImage } from "../src/promptImages.js";
import { getQueueDenial, runQueued } from "../src/promptQueue.js";
import type { BotClient } from "../src/types/command.js";
import { formatSources } from "../src/webSearch.js";

// A stand-in for LM Studio, SearXNG and Fluxer's pictures.
let loaded = true;
let answer = "Hello!";
let asked: {
  model: string;
  messages: ChatMessage[];
  tools?: unknown[];
  tool_choice?: string;
  reasoning_effort?: string;
}[] = [];
let query: string | null = null;
let searchWorks = true;
const jpeg = Buffer.from("fake picture");
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/search") {
      if (!searchWorks) return new Response("no", { status: 500 });
      return Response.json({
        results: [
          { title: "One", url: "https://www.one.example/a_(b)", content: "x" },
          { title: "Bad", url: "javascript:alert(1)" },
          { title: "Two", url: "https://two.example/", content: null },
        ],
      });
    }
    if (pathname.startsWith("/media/")) {
      return new Response(jpeg, {
        headers: { "content-type": `image/${searchParams.get("format")}` },
      });
    }
    if (pathname === "/api/v1/models") {
      return Response.json({
        models: [
          { type: "embedding", loaded_instances: [{ id: "embedder" }] },
          { type: "llm", loaded_instances: [] },
          {
            type: "llm",
            loaded_instances: loaded ? [{ id: "mine" }] : [],
            capabilities: {
              vision: true,
              reasoning: { allowed_options: ["off", "on"] },
            },
          },
        ],
      });
    }
    const body = (await request.json()) as (typeof asked)[number];
    asked.push(body);
    if (body.tools && query) {
      const call = {
        function: { name: "web_search", arguments: JSON.stringify({ query }) },
      };
      return Response.json({
        choices: [{ message: { content: "", tool_calls: [call] } }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      });
    }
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
  query = null;
  searchWorks = true;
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

const signal = AbortSignal.timeout(5000);
const hi: ChatMessage[] = [{ role: "user", content: "yo" }];

test("finds the loaded chat model and hides its thinking", async () => {
  answer = "<think>hmm</think>\n\nHi";
  expect(await getLoadedModel(url)).toEqual({
    id: "mine",
    vision: true,
    canSkipThinking: true,
  });
  expect(
    await complete({
      model: "mine",
      messages: hi,
      signal,
      baseUrl: url,
    }),
  ).toEqual({ text: "Hi", queries: [], tokens: { input: 1200, output: 34 } });
  expect(asked[0]?.tools).toBeUndefined();
});

test("never guesses a model when none is loaded", async () => {
  loaded = false;
  await expect(getLoadedModel(url)).rejects.toMatchObject({
    reason: "no-model",
  });
});

test("reports an unreachable AI as offline", async () => {
  await expect(getLoadedModel("http://127.0.0.1:9/v1")).rejects.toMatchObject({
    reason: "offline",
  });
});

const request = {
  model: { id: "mine", vision: true, canSkipThinking: true },
  turns: hi,
  images: [],
  forceSearch: false,
  question: "yo",
};
const root = `http://127.0.0.1:${server.port}`;

test("answers directly when no search is needed", async () => {
  expect(await answerPrompt(request, root, url)).toEqual({
    text: "Hello!",
    model: "mine",
    tokens: { input: 1200, output: 34 },
  });
  expect(asked).toHaveLength(1);
  expect(asked[0]?.tool_choice).toBe("auto");
  expect(asked[0]?.reasoning_effort).toBeUndefined();
});

test("searches when the AI asks, then answers without the tool", async () => {
  query = "big news";
  answer = "It happened [1], [9].";
  const result = await answerPrompt(request, root, url);
  expect(asked).toHaveLength(2);
  expect(asked[1]?.tools).toBeUndefined();
  expect(asked[1]?.messages.at(-1)?.content).toContain("[2] Two");
  expect(JSON.stringify(asked[1])).not.toContain("javascript:");
  expect(result).toEqual({
    text: "It happened [1], [9].",
    model: "mine",
    tokens: { input: 1300, output: 44 },
    searches: ["big news"],
    sources: "Sources: [1: one.example](<https://www.one.example/a_%28b%29>)",
  });
});

test("!prompt search always searches, and survives a broken search", async () => {
  searchWorks = false;
  answer = '"pasta recipe"\nextra';
  const result = await answerPrompt(
    { ...request, forceSearch: true },
    root,
    url,
  );
  // First only a search phrase, without the slow thinking step.
  expect(asked[0]?.tools).toBeUndefined();
  expect(asked[0]?.reasoning_effort).toBe("none");
  expect(asked[1]?.reasoning_effort).toBe("none");
  expect(result.searches).toEqual(["pasta recipe"]);
  expect(asked[1]?.messages.at(-1)?.content).toContain("isn't working");
});

test("offers no search when it isn't set up", async () => {
  await answerPrompt(request, "", url);
  expect(asked[0]?.tools).toBeUndefined();
  expect(asked[0]?.messages[0]?.content).toContain("can't search the web");
});

test("sends pictures with the question", async () => {
  await answerPrompt({ ...request, images: ["data:x"] }, "", url);
  expect(asked[0]?.messages.at(-1)?.content as unknown).toEqual([
    { type: "text", text: "yo" },
    { type: "image_url", image_url: { url: "data:x" } },
  ]);
});

test("finds pictures and GIFs, but not other files or link previews", () => {
  const thumbnail = { proxy_url: "gif" };
  expect(
    findImages({
      attachments: [
        { content_type: "image/png", proxy_url: "png" },
        { content_type: "video/mp4", proxy_url: "mp4" },
      ],
      embeds: [
        { type: "gifv", thumbnail },
        { type: "link", thumbnail: { proxy_url: "preview" } },
      ],
      message_snapshots: [
        { attachments: [{ content_type: "image/webp", proxy_url: "fwd" }] },
      ],
    }),
  ).toEqual(["png", "gif", "fwd"]);
});

test("loads pictures as JPEG, only from Fluxer's media address", async () => {
  expect(await loadImage(`${root}/media/a.gif`, `${root}/api`)).toBe(
    `data:image/jpeg;base64,${jpeg.toString("base64")}`,
  );
  for (const bad of [
    "http://192.168.0.1/media/a.png",
    `${root}/api/v1/users`,
    `${root}/media/../api/x`,
  ]) {
    await expect(loadImage(bad, `${root}/api`)).rejects.toThrow("Not a Fluxer");
  }
});

test("source links ignore numbers that don't exist", () => {
  const results = [{ title: "t", url: "https://a.example/", snippet: "" }];
  expect(formatSources("x [1, 2] [0]", results)).toBe(
    "Sources: [1: a.example](<https://a.example/>)",
  );
  for (const uncited of ["none", "wrong [7]"]) {
    expect(formatSources(uncited, results)).toBe(
      "Top results: [1: a.example](<https://a.example/>)",
    );
  }
  expect(formatSources("none", [])).toBe("");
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
    [bot("A2"), person("!prompt Q2", "Bob"), person("Q1")],
    person("Q3"),
    "99",
  );
  expect(messages).toEqual([
    { role: "user", content: "Ann: Q1\n\nBob: Q2" },
    { role: "assistant", content: "A2" },
    { role: "user", content: "Ann: Q3" },
  ]);
});

test("starts with a user turn and limits old messages", () => {
  const messages = buildMessages(
    [bot("x".repeat(MAX_CONTEXT_CHARS + 50)), person("dropped")],
    person("Q"),
    "99",
  );
  expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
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
  const searched = formatAnswer({
    text: "Hi",
    model: "mine",
    searches: ["a\nb"],
    sources: "Sources: [1: x](<https://x/>)",
  });
  expect(searched).toBe(
    "Hi\n\n-# Sources: [1: x](<https://x/>)\n-# Searched the web: a b\n-# Answered by: mine",
  );
  expect(stripFooter(searched)).toBe("Hi");
  expect(formatAnswer({ text: "Hi", model: "mine" })).toBe(
    "Hi\n\n-# Answered by: mine",
  );
  const messages = buildMessages([bot(posted)], person("Q"), "99");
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
