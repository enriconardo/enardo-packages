import type { HandledEventStore } from "@enardo/outbox";
import type { MongoTransaction } from "@enardo/transaction-manager-mongo";
import type { Collection, Db } from "mongodb";

export interface MongoHandledEventStoreOptions {
  /** Default "handledEvents". */
  readonly collectionName?: string;
}

interface HandledEventDocument {
  readonly _id: { readonly eventId: string; readonly handlerName: string };
  readonly handledAt: Date;
}

/** The handled-event marks in a Mongo collection, written in the caller's transaction. */
export class MongoHandledEventStore implements HandledEventStore<MongoTransaction> {
  readonly #collection: Collection<HandledEventDocument>;

  constructor(db: Db, options?: MongoHandledEventStoreOptions) {
    this.#collection = db.collection<HandledEventDocument>(
      options?.collectionName ?? "handledEvents",
    );
  }

  /**
   * An upsert, not an insert: a duplicate-key error aborts a transaction, so
   * an existing mark resolves `false` with no error.
   */
  async markHandled(
    eventId: string,
    handlerName: string,
    context: MongoTransaction,
  ): Promise<boolean> {
    const result = await this.#collection.updateOne(
      { _id: { eventId, handlerName } },
      { $setOnInsert: { handledAt: new Date() } },
      { upsert: true, session: context.session },
    );
    return result.upsertedCount === 1;
  }
}
