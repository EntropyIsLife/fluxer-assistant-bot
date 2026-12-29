import { expect, test } from "bun:test";
import { execute } from "../../src/commands/help.js";
import { createMessagePayload, createMockClient } from "../helpers.js";

test("help lists the reminder commands", async () => {
  const { client, createMessage } = createMockClient();
  await execute(client, createMessagePayload(), []);
  const text = createMessage.mock.calls[0]?.[1].content as string;
  expect(text).toContain("!remindme");
  expect(text).toContain("!remind list");
});
