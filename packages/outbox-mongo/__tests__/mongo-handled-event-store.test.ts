import type { MongoDatabase } from "@enardo/database-mongo";
import { MongoTransactionManager } from "@enardo/transaction-manager-mongo";
import type { Collection } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handledEventsSchema } from "~/handled-events.schema";
import { MongoHandledEventStore } from "~/mongo-handled-event.store";
import { createDatabase, dropDatabase, syncSchemas } from "./support/fixtures";

describe("MongoHandledEventStore.markHandled", () => {
  let database: MongoDatabase;
  let marks: Collection;
  let transactionManager: MongoTransactionManager;
  let store: MongoHandledEventStore;

  beforeEach(async () => {
    database = await createDatabase();
    await syncSchemas(database);
    marks = database.getDb().collection("handledEvents");
    transactionManager = new MongoTransactionManager(database.getClient());
    store = new MongoHandledEventStore(database.getDb());
  });

  afterEach(async () => {
    await dropDatabase(database);
  });

  function markHandled(
    eventId: string,
    handlerName: string,
    target: MongoHandledEventStore = store,
  ): Promise<boolean> {
    return transactionManager.runInTransaction((transaction) =>
      target.markHandled(eventId, handlerName, transaction),
    );
  }

  it("resolves true when it records the mark, then false for the same pair, with one document", async () => {
    expect(await markHandled("event-1", "send-receipt")).toBe(true);
    expect(await markHandled("event-1", "send-receipt")).toBe(false);

    const documents = await marks.find().toArray();
    expect(documents).toEqual([
      {
        _id: { eventId: "event-1", handlerName: "send-receipt" },
        handledAt: expect.any(Date),
      },
    ]);
    const handledAt: unknown = documents[0]?.handledAt;
    expect(handledAt).toBeInstanceOf(Date);
    // `handledAt` is the store's clock, which can step back by seconds when
    // the host resyncs it: a bracket between two reads of this test's clock
    // flakes, a margin of 60 s either way still catches a fixed date or a
    // value in seconds.
    const skew = Math.abs((handledAt as Date).getTime() - Date.now());
    expect(skew).toBeLessThanOrEqual(60_000);
  });

  it("records each handler of one event, and each event of one handler, apart", async () => {
    expect(await markHandled("event-1", "send-receipt")).toBe(true);
    expect(await markHandled("event-1", "update-stock")).toBe(true);
    expect(await markHandled("event-2", "send-receipt")).toBe(true);

    expect(await marks.countDocuments()).toBe(3);
  });

  it("writes in the transaction of its context: an aborted transaction leaves no mark", async () => {
    const failure = new Error("the handler failed");

    await expect(
      transactionManager.runInTransaction(async (transaction) => {
        expect(
          await store.markHandled("event-1", "send-receipt", transaction),
        ).toBe(true);
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(await marks.countDocuments()).toBe(0);
    expect(await markHandled("event-1", "send-receipt")).toBe(true);
  });

  it("writes to the collection its options name", async () => {
    await database.syncSchema([
      handledEventsSchema({ collectionName: "receiptMarks" }),
    ]);
    const named = new MongoHandledEventStore(database.getDb(), {
      collectionName: "receiptMarks",
    });

    expect(await markHandled("event-1", "send-receipt", named)).toBe(true);

    expect(
      await database.getDb().collection("receiptMarks").find().toArray(),
    ).toMatchObject([
      { _id: { eventId: "event-1", handlerName: "send-receipt" } },
    ]);
    expect(await marks.countDocuments()).toBe(0);
  });
});
