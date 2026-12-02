import type { Event } from "@enardo/events";
import type { ClaimedOutboxMessage, OutboxStore } from "@enardo/outbox";
import type { MongoTransaction } from "@enardo/transaction-manager-mongo";
import { ObjectId, type Collection, type Db } from "mongodb";

export interface MongoOutboxStoreOptions {
  /** Default "outbox": the schema's `collectionName`. */
  readonly collectionName?: string;
}

/** The outbox collection's documents, keyed by the event's id. */
interface OutboxDocument {
  _id: string;
  eventName: string;
  payload?: unknown;
  occurredAt: Date;
  status: "pending" | "dispatched";
  attempts: number;
  nextAttemptAt: Date;
  lease: { token: string; expiresAt: Date } | null;
  dispatchedAt?: Date;
}

/** The outbox in a Mongo collection; `claim` is one atomic `findOneAndUpdate`. */
export class MongoOutboxStore<E extends Event = Event> implements OutboxStore<
  MongoTransaction,
  E
> {
  readonly #collection: Collection<OutboxDocument>;

  constructor(db: Db, options?: MongoOutboxStoreOptions) {
    this.#collection = db.collection<OutboxDocument>(
      options?.collectionName ?? "outbox",
    );
  }

  async append(events: readonly E[], context: MongoTransaction): Promise<void> {
    if (events.length === 0) return;
    await this.#collection.insertMany(
      events.map((event) => ({
        _id: event.eventId,
        eventName: event.eventName,
        payload: event.payload,
        occurredAt: event.occurredAt,
        status: "pending",
        attempts: 0,
        nextAttemptAt: event.occurredAt,
        lease: null,
      })),
      // An undefined payload, or one inside the payload, is omitted: the
      // default stores `null`, which the schema's `payload` would accept but
      // the message would read back changed.
      { session: context.session, ignoreUndefined: true },
    );
  }

  async claim(options: {
    readonly now: Date;
    readonly leaseDuration: number;
  }): Promise<ClaimedOutboxMessage<E> | null> {
    const { now, leaseDuration } = options;
    const document = await this.#collection.findOneAndUpdate(
      {
        status: "pending",
        nextAttemptAt: { $lte: now },
        $or: [{ lease: null }, { "lease.expiresAt": { $lte: now } }],
      },
      {
        $set: {
          lease: {
            token: new ObjectId().toHexString(),
            expiresAt: new Date(now.getTime() + leaseDuration),
          },
        },
        $inc: { attempts: 1 },
      },
      { sort: { nextAttemptAt: 1 }, returnDocument: "after" },
    );
    if (document?.lease == null) return null;

    // Written by this store, which the schema's validator keeps in shape.
    return {
      eventId: document._id,
      eventName: document.eventName,
      payload: document.payload as E["payload"],
      occurredAt: document.occurredAt,
      status: "pending",
      attempts: document.attempts,
      nextAttemptAt: document.nextAttemptAt,
      lease: document.lease,
    };
  }

  async markDispatched(
    message: ClaimedOutboxMessage<E>,
    dispatchedAt: Date,
  ): Promise<boolean> {
    const result = await this.#collection.updateOne(
      { _id: message.eventId, "lease.token": message.lease.token },
      { $set: { status: "dispatched", lease: null, dispatchedAt } },
    );
    return result.matchedCount === 1;
  }

  async reschedule(
    message: ClaimedOutboxMessage<E>,
    nextAttemptAt: Date,
  ): Promise<boolean> {
    const result = await this.#collection.updateOne(
      { _id: message.eventId, "lease.token": message.lease.token },
      { $set: { lease: null, nextAttemptAt } },
    );
    return result.matchedCount === 1;
  }
}
