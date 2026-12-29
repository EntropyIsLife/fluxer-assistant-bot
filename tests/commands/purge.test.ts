import { expect, mock, test } from "bun:test";
import { execute } from "../../src/commands/purge.js";
import { handlePurgeReply } from "../../src/purgeAllHandler.js";
import {
  createPurgeSession,
  updatePurgeSession,
} from "../../src/purgeSession.js";
import type { BotClient } from "../../src/types/command.js";
import { createMessagePayload } from "../helpers.js";

/** A channel with messages 1..total, where some can't be deleted. */
function channel(total: number, stuck: string[] = []) {
  let ids = Array.from({ length: total }, (_, i) => String(total - i));
  const getMessages = mock(
    async (_c: string, query: { limit: number; before?: string }) => {
      if (query.limit > 100) throw new Error("limit must be 100 or less");
      const { before } = query;
      return ids
        .filter((id) => !before || Number(id) < Number(before))
        .slice(0, query.limit)
        .map((id) => ({ id }));
    },
  );
  const deleteMessage = mock(async (_c: string, id: string) => {
    if (stuck.includes(id)) throw new Error("cannot delete");
    ids = ids.filter((x) => x !== id);
  });
  const createMessage = mock(async (_c: string, _b: { content: string }) => ({
    id: "9999",
  }));
  const client = {
    api: { channels: { getMessages, deleteMessage, createMessage } },
  } as unknown as BotClient;
  return {
    client,
    getMessages,
    left: () => ids,
    text: () => createMessage.mock.calls.at(-1)?.[1].content,
  };
}

test("purge 100 deletes 100 messages plus the command", async () => {
  const c = channel(150);
  const message = createMessagePayload({ id: "150", guild_id: "g" });
  await execute(c.client, message, ["100"]);
  expect(c.left().length).toBe(49);
  expect(c.text()).toBe("100 messages have been purged from chat history.");
});

test("purge reports messages it could not delete", async () => {
  const c = channel(10, ["8"]);
  const message = createMessagePayload({ id: "10", guild_id: "g" });
  await execute(c.client, message, ["3"]);
  expect(c.text()).toBe(
    "2 messages have been purged from chat history. 1 couldn't be deleted.",
  );
});

test("purge all finishes even if a message can't be deleted", async () => {
  const c = channel(250, ["42", "200"]);
  const session = createPurgeSession("user-1", "channel-1");
  updatePurgeSession("user-1", "channel-1", { state: "awaiting_code" });
  await handlePurgeReply(
    c.client,
    createMessagePayload({ content: session.confirmationCode, guild_id: "g" }),
  );
  expect(c.left()).toEqual(["200", "42"]);
  expect(c.getMessages.mock.calls.length).toBeLessThan(6);
}, 5000);
