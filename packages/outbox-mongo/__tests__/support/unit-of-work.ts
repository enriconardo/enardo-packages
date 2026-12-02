import type { MongoTransaction } from "@enardo/transaction-manager-mongo";
import type { FlushUnit, UnitOfWorkParticipant } from "@enardo/uow-repository";
import type { Collection, Document } from "mongodb";

/**
 * An aggregate's write and the events it raised, as a repository plans them:
 * each document is inserted with the transaction's session, and the events
 * are handed to the unit of work at commit.
 */
export class AggregateWrites<TEvent> implements UnitOfWorkParticipant<
  MongoTransaction,
  TEvent
> {
  #documents: Document[] = [];
  #events: TEvent[] = [];

  constructor(private readonly collection: Collection) {}

  /** Plans the insert of `document`, which raised `events`. */
  add(document: Document, events: readonly TEvent[]): void {
    this.#documents.push(document);
    this.#events.push(...events);
  }

  planFlush(): readonly FlushUnit<MongoTransaction>[] {
    return this.#documents.map((document) => ({
      kind: "insert",
      run: async ({ session }: MongoTransaction) => {
        // A copy: the driver sets `_id` on the document it inserts.
        await this.collection.insertOne({ ...document }, { session });
      },
    }));
  }

  hasPendingChanges(): boolean {
    return this.#documents.length > 0;
  }

  pullEvents(): readonly TEvent[] {
    return this.#events.splice(0);
  }

  clear(): void {
    this.#documents = [];
    this.#events = [];
  }
}
