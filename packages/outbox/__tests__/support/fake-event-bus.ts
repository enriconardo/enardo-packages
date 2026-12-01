import type { ContextArgument, Event, EventBus } from "@enardo/events";
import { type Deferred, deferred } from "./deferred";

/** One call of `publish`, as it was made. */
export interface PublishCall<E extends Event> {
  readonly event: E;
  /** The context arguments `publish` got after the event. */
  readonly context: readonly unknown[];
}

/**
 * A bus that records what it is asked to publish and resolves, or stays
 * pending while the test holds the publish, or rejects as the test says. The relay only publishes, one
 * event at a time: `subscribe` and `publishAll` throw.
 */
export class FakeEventBus<E extends Event = Event> implements EventBus<E> {
  readonly publishCalls: PublishCall<E>[] = [];
  /** The most publishes that were pending at once. */
  maxConcurrentPublishes = 0;

  readonly #holds: Deferred<void>[] = [];
  readonly #failures: unknown[] = [];
  #pending = 0;

  subscribe(): void {
    throw new Error("FakeEventBus: the relay never subscribes");
  }

  async publish(
    event: E,
    ...context: ContextArgument<undefined>
  ): Promise<void> {
    this.publishCalls.push({ event, context });
    this.#pending += 1;
    this.maxConcurrentPublishes = Math.max(
      this.maxConcurrentPublishes,
      this.#pending,
    );
    try {
      const hold = this.#holds.shift();
      if (hold !== undefined) {
        await hold.promise;
      }
      if (this.#failures.length > 0) {
        throw this.#failures.shift();
      }
    } finally {
      this.#pending -= 1;
    }
  }

  publishAll(): Promise<void> {
    return Promise.reject(
      new Error("FakeEventBus: the relay publishes one event at a time"),
    );
  }

  /** Keeps the next `publish` pending until the returned deferred resolves. */
  holdNextPublish(): Deferred<void> {
    const hold = deferred<void>();
    this.#holds.push(hold);
    return hold;
  }

  /**
   * Makes the next `publish` reject with `error`, as a bus whose handlers
   * failed does; after its hold, when one is set. Each call queues one
   * failure.
   */
  failNextPublish(error: unknown): void {
    this.#failures.push(error);
  }

  /** The events published, in order. */
  published(): E[] {
    return this.publishCalls.map((call) => call.event);
  }
}
