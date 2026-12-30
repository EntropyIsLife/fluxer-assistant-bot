import { afterAll, mock } from "bun:test";

/**
 * Replaces parts of a file in src/ for the current test file only. Plain
 * mock.module() stays active for every test file that runs afterwards, and the
 * order of files differs between computers.
 */
export async function mockModule(
  file: string,
  fakes: Record<string, unknown>,
): Promise<void> {
  const path = new URL(`../src/${file}`, import.meta.url).pathname;
  const original = { ...(await import(path)) };
  mock.module(path, () => ({ ...original, ...fakes }));
  afterAll(() => {
    mock.module(path, () => original);
  });
}
