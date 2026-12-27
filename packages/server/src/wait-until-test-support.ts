/**
 * For tests that must wait for something another part of the program does: poll a condition that
 * is true when the thing has really happened (a handler was entered, a process is running, a
 * line was written), and give up only at a generous deadline. A fixed sleep guesses how long the
 * thing takes; on a slow machine the guess is wrong. See docs/testing.md, "Writing timing-safe tests".
 */
export async function waitUntil(
  condition: () => boolean | Promise<boolean>,
  what: string,
  { timeoutMs = 20_000, everyMs = 5 }: { timeoutMs?: number; everyMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Gave up waiting for ${what} after ${timeoutMs} ms.`);
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}
