import type { Tracker } from '@rangefinder-dev/ports';

/**
 * The tracker of a deployment that has none: a team using only the review, say. It reads as empty,
 * so everything that would show slices shows that there are none, and nothing pretends otherwise.
 */
export class NoTracker implements Tracker {
  async listSlices() {
    return { slices: [], problems: [] };
  }
  async getSlice() {
    return null;
  }
  async getFeature() {
    return null;
  }
  async listTasks() {
    return { tasks: [], problems: [] };
  }
  async listTasksFor() {
    return { tasks: [], problems: [] };
  }
  async getNote() {
    return null;
  }
}
