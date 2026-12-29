import { AI_API_KEY, AI_BASE_URL } from "./config.js";

const CONNECT_TIMEOUT_MS = 5_000;
const ANSWER_TIMEOUT_MS = 4 * 60_000;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiAnswer {
  text: string;
  model: string;
  /** Missing if LM Studio didn't report it. */
  tokens?: { input: number; output: number };
}

export type AiErrorReason = "offline" | "no-model" | "timeout" | "failed";

export class AiError extends Error {
  constructor(
    readonly reason: AiErrorReason,
    detail?: string,
  ) {
    super(detail ?? reason);
    this.name = "AiError";
  }
}

const headers: Record<string, string> = {
  "Content-Type": "application/json",
  ...(AI_API_KEY ? { Authorization: `Bearer ${AI_API_KEY}` } : {}),
};

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    const body = (await response.text()).slice(0, 500);
    throw new AiError("failed", `HTTP ${response.status}: ${body}`);
  }
  return response.json();
}

/**
 * The model that is loaded in LM Studio right now. Asking for any other model
 * could make LM Studio load it, so never guess a name.
 */
export async function getLoadedModel(baseUrl = AI_BASE_URL): Promise<string> {
  let response: Response;
  try {
    response = await fetch(new URL("/api/v1/models", baseUrl), {
      headers,
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
    });
  } catch (error) {
    throw new AiError("offline", String(error));
  }
  const { models = [] } = (await readJson(response)) as {
    models?: { type?: string; loaded_instances?: { id: string }[] }[];
  };
  for (const model of models) {
    const id = model.loaded_instances?.[0]?.id;
    if (id && model.type === "llm") return id;
  }
  throw new AiError("no-model");
}

/** Some models write their thinking into the answer itself. */
export function stripThinking(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/^[\s\S]*<\/think>/, "")
    .replace(/<think>[\s\S]*$/, "")
    .trim();
}

export async function askAi(
  messages: ChatMessage[],
  baseUrl = AI_BASE_URL,
): Promise<AiAnswer> {
  const model = await getLoadedModel(baseUrl);
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model, messages, stream: false }),
      signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
    });
    const data = (await readJson(response)) as {
      choices?: { message?: { content?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = stripThinking(data.choices?.[0]?.message?.content ?? "");
    if (!text) throw new AiError("failed", "The model gave an empty answer");
    const input = data.usage?.prompt_tokens;
    const output = data.usage?.completion_tokens;
    return {
      text,
      model,
      tokens:
        input !== undefined && output !== undefined
          ? { input, output }
          : undefined,
    };
  } catch (error) {
    if (error instanceof AiError) throw error;
    const timedOut = (error as Error | null)?.name === "TimeoutError";
    throw new AiError(timedOut ? "timeout" : "offline", String(error));
  }
}
