import type { Clock } from '@rangefinder-dev/ports';

export class FixedClock implements Clock {
  readonly #at: Date;
  constructor(iso: string) {
    this.#at = new Date(iso);
  }
  now(): Date {
    return new Date(this.#at);
  }
}
