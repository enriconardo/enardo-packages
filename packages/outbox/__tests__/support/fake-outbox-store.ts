import type { Event } from "@enardo/events";
import type { Transaction } from "@enardo/transaction-manager";
import type { ClaimedOutboxMessage, OutboxMessage } from "~/outbox-message";
import type { OutboxStore } from "~/outbox-store";
import { type Deferred, deferred } from "./deferred";

/** The options of one `claim`, as the relay passed them. */
export interface ClaimCall {
  readonly now: Date;
  readonly leaseDuration: number;
}

/** One call of `markDispatched` or `reschedule`, as it was made. */
export interface LeasedWriteCall {
  readonly eventId: string;
  /** The token of the lease the call presented. */
  readonly token: string;
  /** `dispatchedAt` for `markDispatched`, `nextAttemptAt` for `reschedule`. */
  readonly at: Date;
}

/**
 * An outbox in memory, with the port's semantics: a claim takes the due
 * message of earliest `nextAttemptAt`, sets a new lease and counts the
 * attempt; a write holds only with the lease's current token.
 *
 * `holdNextClaim` and `holdNextMarkDispatched` keep the next call pending
 * until the test releases it, and every call is recorded, so a test sees what
 * the relay did and when.
 */
export class FakeOutboxStore<E extends Event = Event> implements OutboxStore<
  Transaction,
  E
> {
  readonly claimCalls: ClaimCall[] = [];
  readonly markDispatchedCalls: LeasedWriteCall[] = [];
  readonly rescheduleCalls: LeasedWriteCall[] = [];
  /** The most calls of the store that were pending at once. */
  maxConcurrentCalls = 0;

  readonly #messages: OutboxMessage<E>[] = [];
  readonly #claimHolds: Deferred<void>[] = [];
  readonly #markDispatchedHolds: Deferred<void>[] = [];
  #tokens = 0;
  #pendingCalls = 0;

  // The fake has no transaction: `append` writes at once.
  append(events: readonly E[]): Promise<void> {
    for (const event of events) {
      this.#messages.push({
        eventId: event.eventId,
        eventName: event.eventName,
        payload: event.payload,
        occurredAt: event.occurredAt,
        status: "pending",
        attempts: 0,
        nextAttemptAt: event.occurredAt,
        lease: null,
      });
    }
    return Promise.resolve();
  }

  async claim(options: {
    readonly now: Date;
    readonly leaseDuration: number;
  }): Promise<ClaimedOutboxMessage<E> | null> {
    this.claimCalls.push({
      now: options.now,
      leaseDuration: options.leaseDuration,
    });
    return this.#track(async () => {
      const hold = this.#claimHolds.shift();
      if (hold !== undefined) {
        await hold.promise;
      }
      const now = options.now.getTime();
      let due: { index: number; message: OutboxMessage<E> } | undefined;
      this.#messages.forEach((message, index) => {
        const isDue =
          message.status === "pending" &&
          message.nextAttemptAt.getTime() <= now &&
          (message.lease === null || message.lease.expiresAt.getTime() <= now);
        if (
          isDue &&
          (due === undefined ||
            message.nextAttemptAt.getTime() <
              due.message.nextAttemptAt.getTime())
        ) {
          due = { index, message };
        }
      });
      if (due === undefined) {
        return null;
      }
      this.#tokens += 1;
      const claimed: ClaimedOutboxMessage<E> = {
        ...due.message,
        status: "pending",
        attempts: due.message.attempts + 1,
        lease: {
          token: `lease-${String(this.#tokens)}`,
          expiresAt: new Date(now + options.leaseDuration),
        },
      };
      this.#messages[due.index] = claimed;
      // A copy, so that the relay cannot change the stored message.
      return { ...claimed, lease: { ...claimed.lease } };
    });
  }

  async markDispatched(
    message: ClaimedOutboxMessage<E>,
    dispatchedAt: Date,
  ): Promise<boolean> {
    this.markDispatchedCalls.push({
      eventId: message.eventId,
      token: message.lease.token,
      at: dispatchedAt,
    });
    return this.#track(async () => {
      const hold = this.#markDispatchedHolds.shift();
      if (hold !== undefined) {
        await hold.promise;
      }
      const index = this.#leasedIndex(message);
      const stored = this.#messages[index];
      if (stored === undefined) {
        return false;
      }
      this.#messages[index] = {
        ...stored,
        status: "dispatched",
        lease: null,
        dispatchedAt,
      };
      return true;
    });
  }

  reschedule(
    message: ClaimedOutboxMessage<E>,
    nextAttemptAt: Date,
  ): Promise<boolean> {
    this.rescheduleCalls.push({
      eventId: message.eventId,
      token: message.lease.token,
      at: nextAttemptAt,
    });
    return this.#track(() => {
      const index = this.#leasedIndex(message);
      const stored = this.#messages[index];
      if (stored === undefined) {
        return Promise.resolve(false);
      }
      this.#messages[index] = { ...stored, lease: null, nextAttemptAt };
      return Promise.resolve(true);
    });
  }

  /** Keeps the next `claim` pending, before it reads the outbox, until the returned deferred resolves. */
  holdNextClaim(): Deferred<void> {
    const hold = deferred<void>();
    this.#claimHolds.push(hold);
    return hold;
  }

  /** Keeps the next `markDispatched` pending, before it writes, until the returned deferred resolves. */
  holdNextMarkDispatched(): Deferred<void> {
    const hold = deferred<void>();
    this.#markDispatchedHolds.push(hold);
    return hold;
  }

  /** The stored message of `eventId`, as it is now. */
  message(eventId: string): OutboxMessage<E> | undefined {
    return this.#messages.find((message) => message.eventId === eventId);
  }

  /** The index of the message `message` leases, if it still holds that lease; -1 otherwise. */
  #leasedIndex(message: ClaimedOutboxMessage<E>): number {
    return this.#messages.findIndex(
      (stored) =>
        stored.eventId === message.eventId &&
        stored.lease !== null &&
        stored.lease.token === message.lease.token,
    );
  }

  async #track<T>(call: () => Promise<T>): Promise<T> {
    this.#pendingCalls += 1;
    this.maxConcurrentCalls = Math.max(
      this.maxConcurrentCalls,
      this.#pendingCalls,
    );
    try {
      return await call();
    } finally {
      this.#pendingCalls -= 1;
    }
  }
}
