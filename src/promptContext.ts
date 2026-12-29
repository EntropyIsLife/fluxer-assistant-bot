import type { AiAnswer, ChatMessage } from "./aiClient.js";

export const MAX_CHAIN_MESSAGES = 10;
/** Kept small because models are often loaded with a short memory. */
export const MAX_CONTEXT_CHARS = 8_000;

export interface ChainMessage {
  content: string;
  authorId: string;
  authorName: string;
  images?: string[];
}

interface MessageBody {
  content?: string | null;
  embeds?: {
    type?: string;
    image?: { proxy_url?: string } | null;
    thumbnail?: { proxy_url?: string } | null;
    author?: { name?: string } | null;
    title?: string | null;
    description?: string | null;
    fields?: { name: string; value: string }[] | null;
  }[];
  attachments?: {
    filename?: string;
    content_type?: string | null;
    proxy_url?: string;
  }[];
}

export interface QuotedMessage extends MessageBody {
  /** The text of a forwarded message, either wrapped in `message` or not. */
  message_snapshots?: (MessageBody & { message?: MessageBody })[];
}

function describeBody(body: MessageBody): string[] {
  return [
    body.content,
    ...(body.embeds ?? []).flatMap((embed) => [
      embed.author?.name,
      embed.title,
      embed.description,
      ...(embed.fields ?? []).map((field) => `${field.name}: ${field.value}`),
    ]),
    ...(body.attachments ?? []).map((file) =>
      file.content_type?.startsWith("image/")
        ? `[picture: ${file.filename}]`
        : `[attached file you can't open: ${file.filename}]`,
    ),
  ].filter((part): part is string => Boolean(part?.trim()));
}

/** Everything readable in a message, including quote boxes and forwards. */
export function describeMessage(message: QuotedMessage): string {
  const forwarded = (message.message_snapshots ?? []).flatMap((snapshot) =>
    describeBody(snapshot.message ?? snapshot),
  );
  return [
    ...describeBody(message),
    ...(forwarded.length > 0 ? ["[forwarded message]", ...forwarded] : []),
  ].join("\n");
}

/**
 * Lets people put "> quoted text" above "!prompt question". Returns the message
 * with the command first, or unchanged if it isn't written that way.
 */
export function moveQuoteAfterPrompt(content: string, prefix: string): string {
  const quote = /^(?:>[^\n]*\n\s*)+/.exec(content)?.[0];
  if (!quote) return content;
  const rest = content.slice(quote.length);
  if (!rest.startsWith(prefix)) return content;
  const command = /^\s*prompt(?:\s+|$)/.exec(rest.slice(prefix.length))?.[0];
  if (!command) return content;
  const question = rest.slice(prefix.length + command.length);
  return `${prefix}prompt ${quote.trim()}\n\n${question}`.trim();
}

/** The question without "!prompt" (or a mention) in front, line breaks kept. */
export function stripCommand(content: string): string {
  return content.replace(/^(?:<@!?\d+>\s*|\S{1,10}?\s*)prompt(?:\s+|$)/, "");
}

/** The answer as posted, with the model and token count underneath. */
export function formatAnswer({
  text,
  model,
  tokens,
  searches,
  sources,
}: AiAnswer): string {
  const count = (n: number) => n.toLocaleString("en-US");
  const usage = tokens
    ? ` · ${count(tokens.input + tokens.output)} tokens (${count(tokens.input)} in, ${count(tokens.output)} out)`
    : "";
  const lines = [
    sources ? `-# ${sources}` : "",
    searches
      ? `-# Searched the web: ${searches.join(" · ").replace(/\s+/g, " ")}`
      : "",
    `-# Answered by: ${model}${usage}`,
  ].filter(Boolean);
  return `${text}\n\n${lines.join("\n")}`;
}

/** Removes those lines again, so the AI doesn't start copying it. */
export function stripFooter(content: string): string {
  return content.replace(
    /(?:\s*\n-# (?:Sources|Top results|Searched the web|Answered by): [^\n]*)+$/,
    "",
  );
}

/**
 * Builds the conversation for the AI. `chain` is the replied-to messages,
 * newest first. Many models insist that user and assistant take turns, starting
 * with the user, so neighbouring messages from people are merged.
 */
export function buildMessages(
  chain: ChainMessage[],
  question: ChainMessage,
  botId: string | undefined,
): ChatMessage[] {
  const turns: ChatMessage[] = [];
  let budget = MAX_CONTEXT_CHARS;
  for (const item of chain) {
    if (budget <= 0) break;
    const isBot = item.authorId === botId;
    const text = (
      isBot ? stripFooter(item.content) : stripCommand(item.content)
    ).trim();
    if (!text) continue;
    const kept = text.length > budget ? `${text.slice(0, budget)}…` : text;
    budget -= kept.length;
    turns.unshift({
      role: isBot ? "assistant" : "user",
      content: isBot ? kept : `${item.authorName}: ${kept}`,
    });
  }
  turns.push({
    role: "user",
    content: `${question.authorName}: ${question.content}`,
  });
  if (turns[0]?.role === "assistant") {
    turns.unshift({ role: "user", content: "(earlier messages left out)" });
  }

  const merged: ChatMessage[] = [];
  for (const turn of turns) {
    const last = merged.at(-1);
    if (last?.role === turn.role) last.content += `\n\n${turn.content}`;
    else merged.push({ ...turn });
  }
  return merged;
}
