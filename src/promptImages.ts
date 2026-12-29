import { API_BASE_URL } from "./config.js";
import type { QuotedMessage } from "./promptContext.js";

export const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 15_000;

/** Addresses of the pictures and GIFs in a message, including forwards. */
export function findImages(message: QuotedMessage): string[] {
  const bodies = [
    message,
    ...(message.message_snapshots ?? []).map((s) => s.message ?? s),
  ];
  return bodies
    .flatMap((body) => [
      ...(body.attachments ?? [])
        .filter((file) => file.content_type?.startsWith("image/"))
        .map((file) => file.proxy_url),
      ...(body.embeds ?? []).map(
        (embed) =>
          embed.image?.proxy_url ??
          (embed.type === "gifv" || embed.type === "image"
            ? embed.thumbnail?.proxy_url
            : undefined),
      ),
    ])
    .filter((url): url is string => Boolean(url));
}

/**
 * Downloads a picture as a still JPEG (LM Studio can't read WebP or GIF).
 * Only ever contacts Fluxer's own media address, never other sites.
 */
export async function loadImage(
  address: string,
  apiBaseUrl = API_BASE_URL,
): Promise<string> {
  const url = new URL(address);
  if (
    url.origin !== new URL(apiBaseUrl).origin ||
    !url.pathname.startsWith("/media/")
  ) {
    throw new Error("Not a Fluxer media address");
  }
  url.searchParams.set("format", "jpeg");
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
  });
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !/^image\/(jpeg|png)/.test(type)) {
    throw new Error(`Couldn't load image: HTTP ${response.status} ${type}`);
  }
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) {
    throw new Error("Image is too large");
  }
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > MAX_IMAGE_BYTES) throw new Error("Image is too large");
  return `data:${type.split(";")[0]};base64,${data.toString("base64")}`;
}
