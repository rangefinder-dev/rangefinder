import type { User } from '@rangefinder-dev/core';
import type { Identity } from '@rangefinder-dev/ports';

/** Everyone is the one configured user. Only safe on a loopback address, or in a demo. */
export class LocalIdentity implements Identity {
  readonly #user: User;
  constructor(user: User) {
    this.#user = user;
  }
  async identify(): Promise<User> {
    return { ...this.#user };
  }
}
