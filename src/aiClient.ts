import { AI_API_KEY, AI_BASE_URL } from "./config.js";

const CONNECT_TIMEOUT_MS = 5_000;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiAnswer {
  text: string;
  model: string;
  /** Missing if LM Studio didn't report it. */
  tokens?: { input: number; output: number };
  /** What was searched for on the web, if anything. */
  searches?: string[];
  /** Ready-made line of links to the search results. */
  sources?: string;
}

export interface LoadedModel {
  id: string;
  vision: boolean;
  /** Whether its thinking step can be turned off. */
  canSkipThinking: boolean;
}

export interface CompletionRequest {
  model: string;
  messages: ChatMessage[];
  /** Pictures as data addresses, shown with the last message. */
  images?: string[];
  /** Let the AI ask for a web search instead of answering. */
  offerSearch?: boolean;
  /** Much faster; only for models that allow it. */
  skipThinking?: boolean;
  signal: AbortSignal;
  baseUrl?: string;
}

export interface Completion {
  /** Empty only if the AI asked for a search. */
  text: string;
  queries: string[];
  tokens?: { input: number; output: number };
}

const SEARCH_TOOL = {
  type: "function",
  function: {
    name: "web_search",
    description: "Search the web for current or uncertain information.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to search for" },
      },
      required: ["query"],
    },
  },
};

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
export async function getLoadedModel(
  baseUrl = AI_BASE_URL,
): Promise<LoadedModel> {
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
    models?: {
      type?: string;
      loaded_instances?: { id: string }[];
      capabilities?: {
        vision?: boolean;
        reasoning?: { allowed_options?: string[] };
      };
    }[];
  };
  for (const model of models) {
    const id = model.loaded_instances?.[0]?.id;
    if (id && model.type === "llm") {
      return {
        id,
        vision: model.capabilities?.vision ?? false,
        canSkipThinking:
          model.capabilities?.reasoning?.allowed_options?.includes("off") ??
          false,
      };
    }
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

function readQuery(args: string | undefined): string {
  try {
    const { query } = JSON.parse(args ?? "") as { query?: unknown };
    return typeof query === "string" ? query.trim().slice(0, 200) : "";
  } catch {
    return "";
  }
}

export async function complete({
  model,
  messages,
  images = [],
  offerSearch = false,
  skipThinking = false,
  signal,
  baseUrl = AI_BASE_URL,
}: CompletionRequest): Promise<Completion> {
  const withImages = messages.map((message, i) =>
    images.length > 0 && i === messages.length - 1
      ? {
          role: message.role,
          content: [
            { type: "text", text: message.content },
            ...images.map((url) => ({ type: "image_url", image_url: { url } })),
          ],
        }
      : message,
  );
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages: withImages,
        stream: false,
        ...(offerSearch ? { tools: [SEARCH_TOOL], tool_choice: "auto" } : {}),
        ...(skipThinking ? { reasoning_effort: "none" } : {}),
      }),
      signal,
    });
    const data = (await readJson(response)) as {
      choices?: {
        message?: {
          content?: string | null;
          tool_calls?: { function?: { name?: string; arguments?: string } }[];
        };
      }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const reply = data.choices?.[0]?.message;
    const text = stripThinking(reply?.content ?? "");
    const queries = offerSearch
      ? (reply?.tool_calls ?? [])
          .filter((call) => call.function?.name === "web_search")
          .map((call) => readQuery(call.function?.arguments))
          .filter(Boolean)
      : [];
    if (!text && queries.length === 0) {
      throw new AiError("failed", "The model gave an empty answer");
    }
    const input = data.usage?.prompt_tokens;
    const output = data.usage?.completion_tokens;
    return {
      text,
      queries,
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
