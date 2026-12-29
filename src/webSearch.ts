import { SEARCH_URL } from "./config.js";

const SEARCH_TIMEOUT_MS = 15_000;
const MAX_RESULTS = 6;
const MAX_SNIPPET_LENGTH = 350;

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** Searches through SearXNG. Pages themselves are never opened. */
export async function searchWeb(
  query: string,
  baseUrl = SEARCH_URL,
): Promise<SearchResult[]> {
  const url = new URL("/search", baseUrl);
  url.searchParams.set("format", "json");
  url.searchParams.set("q", query);
  const response = await fetch(url, {
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Search failed: HTTP ${response.status}`);
  const { results = [] } = (await response.json()) as {
    results?: { title?: string; url?: string; content?: string | null }[];
  };
  return results
    .filter((r) => /^https?:\/\//.test(r.url ?? ""))
    .slice(0, MAX_RESULTS)
    .map((r) => ({
      title: r.title ?? "",
      url: r.url ?? "",
      snippet: (r.content ?? "").slice(0, MAX_SNIPPET_LENGTH),
    }));
}

/** Results as numbered text for the AI. */
export function formatResults(results: SearchResult[]): string {
  if (results.length === 0) return "(nothing found)";
  return results
    .map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`)
    .join("\n\n");
}

/**
 * The line of links under an answer. They come from the search itself, so they
 * are never made up. If the AI didn't cite any, the top results are shown.
 */
export function formatSources(answer: string, results: SearchResult[]): string {
  const cited = new Set(
    [...answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)]
      .flatMap((match) => (match[1] ?? "").split(",").map(Number))
      .filter((n) => results[n - 1]),
  );
  const shown =
    cited.size > 0
      ? [...cited].sort((a, b) => a - b)
      : results.slice(0, 3).map((_, i) => i + 1);
  const links = shown.flatMap((n) => {
    const result = results[n - 1];
    if (!result) return [];
    const url = new URL(result.url);
    const href = url.href.replace(
      /[()<>]/g,
      (c) => `%${c.charCodeAt(0).toString(16)}`,
    );
    return [`[${n}: ${url.hostname.replace(/^www\./, "")}](<${href}>)`];
  });
  if (links.length === 0) return "";
  return `${cited.size > 0 ? "Sources" : "Top results"}: ${links.join(" · ")}`;
}
