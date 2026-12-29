import { expect, mock, test } from "bun:test";
import { execute } from "../../src/commands/help.js";
import { createMessagePayload, createMockClient } from "../helpers.js";

test("help lists the reminder commands", async () => {
  const { client, createMessage } = createMockClient();
  await execute(client, createMessagePayload(), []);
  const text = createMessage.mock.calls[0]?.[1].content as string;
  expect(text).toContain("!remindme");
  expect(text).toContain("!remind list");
});

test("help says so when it can't DM the user", async () => {
  const { client, createMessage } = createMockClient();
  Object.assign(client.api, {
    users: { createDM: mock(async () => Promise.reject(new Error("closed"))) },
  });
  await execute(client, createMessagePayload({ guild_id: "g" }), []);
  expect(createMessage.mock.calls.at(-1)?.[1].content).toContain(
    "couldn't send you a DM",
  );
});
