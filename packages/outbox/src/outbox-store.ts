import type { Event } from "@enardo/events";
import type { Transaction } from "@enardo/transaction-manager";
import type { ClaimedOutboxMessage } from "./outbox-message";

/** The outbox's storage. Durations are milliseconds. */
export interface OutboxStore<
  TContext extends Transaction = Transaction,
  E extends Event = Event,
> {
  /**
   * Writes the events as pending messages (attempts 0, `nextAttemptAt` the
   * event's `occurredAt`, no lease), inside the transaction of `context`; it
   * reads no clock. Only `eventId`, `eventName`, `payload` and `occurredAt`
   * of each event are stored. Its signature is the unit of work's
   * `onEvents`. An event whose `eventId` is already in the outbox rejects.
   */
  append(events: readonly E[], context: TContext): Promise<void>;
  /**
   * Claims one due message, the earliest `nextAttemptAt` first: pending,
   * `nextAttemptAt <= now`, with no lease or an expired one. Atomically sets
   * a new lease until `now + leaseDuration` and increments `attempts`.
   * Resolves `null` when none is due.
   */
  claim(options: {
    readonly now: Date;
    readonly leaseDuration: number;
  }): Promise<ClaimedOutboxMessage<E> | null>;
  /** Marks the message dispatched at `dispatchedAt` and clears its lease, if it still holds its lease's token. Resolves whether it did. */
  markDispatched(
    message: ClaimedOutboxMessage<E>,
    dispatchedAt: Date,
  ): Promise<boolean>;
  /** Clears the lease and sets `nextAttemptAt`, if it still holds its lease's token. Resolves whether it did. */
  reschedule(
    message: ClaimedOutboxMessage<E>,
    nextAttemptAt: Date,
  ): Promise<boolean>;
}
