export const COOLDOWN_MS = 10_000;
export const MAX_WAITING = 5;

const busyUsers = new Set<string>();
const lastFinished = new Map<string, number>();
let pending = 0;
let tail: Promise<unknown> = Promise.resolve();

/** Why this person can't ask right now, or null if they can. */
export function getQueueDenial(userId: string): string | null {
  if (busyUsers.has(userId)) {
    return "I'm still working on your last question.";
  }
  const wait = (lastFinished.get(userId) ?? 0) + COOLDOWN_MS - Date.now();
  if (wait > 0) {
    return `Please wait ${Math.ceil(wait / 1000)} more seconds before asking again.`;
  }
  if (pending > MAX_WAITING) {
    return "Too many questions are waiting already. Please try again soon.";
  }
  return null;
}

/** Runs one job at a time, so the AI computer isn't overloaded. */
export async function runQueued<T>(
  userId: string,
  job: () => Promise<T>,
): Promise<T> {
  busyUsers.add(userId);
  pending++;
  const result = tail.then(job);
  tail = result.catch(() => undefined);
  try {
    return await result;
  } finally {
    pending--;
    busyUsers.delete(userId);
    lastFinished.set(userId, Date.now());
  }
}
