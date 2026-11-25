/**
 * The stories that an act is changing at this moment, by key: one act on a slice at a time.
 * A move takes its slice and every one of its stories; so does the writing of a note on a slice
 * shown from several stories. One of these is shared by the two, so that neither goes on while
 * the other holds a story. Taking never waits: it is had at once or not at all.
 *
 * In this process only; a deployment is one process.
 */
export class StoryLocks {
  readonly #held = new Set<string>();

  /**
   * Takes these stories, or none of them when any is already held by another act. Keys this act
   * already holds (`mine`) are passed over; what is taken is added to `mine`, for `free`.
   */
  take(keys: readonly string[], mine: string[]): boolean {
    const wanted = keys.filter((key) => !mine.includes(key));
    if (wanted.some((key) => this.#held.has(key))) return false;
    for (const key of wanted) {
      this.#held.add(key);
      mine.push(key);
    }
    return true;
  }

  free(mine: readonly string[]): void {
    for (const key of mine) this.#held.delete(key);
  }
}
