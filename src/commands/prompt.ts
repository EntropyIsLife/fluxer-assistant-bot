import { AiError, type AiErrorReason, getLoadedModel } from "../aiClient.js";
import { AI_BASE_URL, SEARCH_URL } from "../config.js";
import { answerPrompt } from "../promptAnswer.js";
import {
  buildMessages,
  type ChainMessage,
  describeMessage,
  formatAnswer,
  MAX_CHAIN_MESSAGES,
  type QuotedMessage,
  stripCommand,
} from "../promptContext.js";
import { findImages, loadImage, MAX_IMAGES } from "../promptImages.js";
import { getQueueDenial, runQueued } from "../promptQueue.js";
import type { BotClient, Command } from "../types/command.js";

const MAX_QUESTION_LENGTH = 6_000;
const TYPING_INTERVAL_MS = 8_000;

export const name: Command["name"] = "prompt";

const USAGE =
  "**Usage:**\n" +
  "`!prompt <question>` — Ask the AI something\n" +
  "Reply to a message with `!prompt <question>` to ask about it, or to one of the AI's answers to continue the conversation. It can see pictures too\n" +
  "`!prompt search <question>` — Make it search the web first\n" +
  "`!prompt model` — See which model is running";

const ERROR_TEXT: Record<AiErrorReason, string> = {
  offline: "The AI is offline right now. Please try again later.",
  "no-model": "The AI is on, but no model is loaded right now.",
  timeout: "The AI took too long to answer, so I stopped waiting.",
  failed: "The AI couldn't answer that. Please try again later.",
};

function errorText(error: unknown): string {
  return error instanceof AiError
    ? ERROR_TEXT[error.reason]
    : "Something went wrong. Please try again later.";
}

let botId: string | undefined;

async function getBotId(client: BotClient): Promise<string> {
  // Not api.users.getCurrent(): it sends "%40me", which Fluxer rejects.
  botId ??= ((await client.rest.get("/users/@me")) as { id: string }).id;
  return botId;
}

/** Follows replies upwards, newest first. Reads nothing else in the channel. */
async function loadReplyChain(
  client: BotClient,
  channelId: string,
  firstId: string | undefined,
): Promise<ChainMessage[]> {
  const chain: ChainMessage[] = [];
  let nextId = firstId;
  while (nextId && chain.length < MAX_CHAIN_MESSAGES) {
    try {
      const item = await client.api.channels.getMessage(channelId, nextId);
      chain.push({
        content: describeMessage(item as QuotedMessage),
        images: findImages(item as QuotedMessage),
        authorId: item.author.id,
        authorName: item.author.global_name || item.author.username,
      });
      // Type 0 (or missing) is a normal reply; other types are forwards.
      const reference = item.message_reference;
      nextId = reference?.type ? undefined : reference?.message_id;
    } catch (error) {
      // The message the person replied to matters; older ones are a bonus.
      if (chain.length === 0) throw error;
      break;
    }
  }
  return chain;
}

/** Newest first. A picture that won't load is skipped. */
async function loadImages(addresses: string[]): Promise<string[]> {
  const unique = [...new Set(addresses)].slice(0, MAX_IMAGES);
  const loaded = await Promise.allSettled(unique.map((url) => loadImage(url)));
  return loaded.flatMap((outcome) => {
    if (outcome.status === "fulfilled") return [outcome.value];
    console.error("Failed to load a picture for the AI:", outcome.reason);
    return [];
  });
}

function startTyping(client: BotClient, channelId: string): () => void {
  const show = () => {
    client.api.channels.showTyping(channelId).catch(() => undefined);
  };
  show();
  const timer = setInterval(show, TYPING_INTERVAL_MS);
  return () => clearInterval(timer);
}

export const execute: Command["execute"] = async (
  client,
  message,
  args,
): Promise<void> => {
  const userId = message.author?.id;
  if (!userId) return;
  // AI text must never ping anyone.
  const say = (content: string) =>
    client.api.channels.createMessage(message.channel_id, {
      content,
      allowed_mentions: { parse: [] },
    });
  const reply = async (content: string) => {
    try {
      await client.api.channels.createMessage(message.channel_id, {
        content,
        allowed_mentions: { parse: [] },
        message_reference: { message_id: message.id },
      });
    } catch (error) {
      // The question may have been deleted meanwhile. Only retry if refused,
      // so an answer is never posted twice.
      const status = (error as { status?: number } | null)?.status;
      if (status !== 400 && status !== 404) throw error;
      await say(content);
    }
  };

  if (!AI_BASE_URL) {
    await say("The AI isn't set up on this bot.");
    return;
  }

  if (args.length === 1 && args[0]?.toLowerCase() === "model") {
    try {
      await say(`Running model: \`${(await getLoadedModel()).id}\``);
    } catch (error) {
      console.error("Failed to look up the AI model:", error);
      await say(errorText(error));
    }
    return;
  }

  const reference = message.message_reference;
  const repliedToId = reference?.type ? undefined : reference?.message_id;
  let question = args.length > 0 ? stripCommand(message.content).trim() : "";
  const forceSearch = args[0]?.toLowerCase() === "search";
  if (forceSearch) question = question.replace(/^search\s*/i, "");
  const ownImages = findImages(message as QuotedMessage);
  if (!question && !repliedToId && (forceSearch || ownImages.length === 0)) {
    await say(USAGE);
    return;
  }
  if (question.length > MAX_QUESTION_LENGTH) {
    await say(`That's too long (max ${MAX_QUESTION_LENGTH} characters).`);
    return;
  }
  if (forceSearch && !SEARCH_URL) {
    await say("Web search isn't set up on this bot.");
    return;
  }
  const denial = getQueueDenial(userId);
  if (denial) {
    await say(denial);
    return;
  }

  const stopTyping = startTyping(client, message.channel_id);
  try {
    const answer = await runQueued(userId, async () => {
      const chain = await loadReplyChain(
        client,
        message.channel_id,
        repliedToId,
      );
      const author = message.author as {
        global_name?: string | null;
        username?: string;
      };
      const asked =
        question ||
        (repliedToId
          ? "Please respond to the message above."
          : "Please respond to this picture.");
      const turns = buildMessages(
        chain,
        {
          content: asked,
          authorId: userId,
          authorName: author.global_name || author.username || "User",
        },
        chain.length > 0 ? await getBotId(client) : undefined,
      );
      const model = await getLoadedModel();
      const images = model.vision
        ? await loadImages([
            ...ownImages,
            ...chain.flatMap((item) => item.images ?? []),
          ])
        : [];
      return answerPrompt({
        model,
        turns,
        images,
        forceSearch,
        question: question || chain[0]?.content || asked,
      });
    });
    await reply(formatAnswer(answer));
  } catch (error) {
    console.error("Failed to run prompt command:", error);
    await say(errorText(error));
  } finally {
    stopTyping();
  }
};
