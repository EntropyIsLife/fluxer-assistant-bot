import type { AiAnswer, ChatMessage } from "./aiClient.js";

export const MAX_CHAIN_MESSAGES = 10;
/** Kept small because models are often loaded with a short memory. */
export const MAX_CONTEXT_CHARS = 8_000;

export interface ChainMessage {
  content: string;
  authorId: string;
  authorName: string;
}

/** The question without "!prompt" (or a mention) in front, line breaks kept. */
export function stripCommand(content: string): string {
  return content.replace(/^(?:<@!?\d+>\s*|\S{1,10}?\s*)prompt(?:\s+|$)/, "");
}

/** The answer as posted, with the model and token count underneath. */
export function formatAnswer({ text, model, tokens }: AiAnswer): string {
  const count = (n: number) => n.toLocaleString("en-US");
  const usage = tokens
    ? ` · ${count(tokens.input + tokens.output)} tokens (${count(tokens.input)} in, ${count(tokens.output)} out)`
    : "";
  return `${text}\n\n-# Answered by: ${model}${usage}`;
}

/** Removes that line again, so the AI doesn't start copying it. */
export function stripFooter(content: string): string {
  return content.replace(/\s*\n-# Answered by: [^\n]*$/, "");
}

/**
 * Builds the conversation for the AI. `chain` is the replied-to messages,
 * newest first. Many models insist that user and assistant take turns, starting
 * with the user, so neighbouring messages from people are merged.
 */
export function buildMessages(
  system: string,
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
  return [{ role: "system", content: system }, ...merged];
}
