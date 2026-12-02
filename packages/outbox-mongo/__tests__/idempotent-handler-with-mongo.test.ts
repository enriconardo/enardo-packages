import type { MongoDatabase } from "@enardo/database-mongo";
import { SequentialEventBus } from "@enardo/events";
import {
  IdempotentEventHandler,
  type TransactionalEventHandler,
} from "@enardo/outbox";
import {
  MongoTransactionManager,
  type MongoTransaction,
} from "@enardo/transaction-manager-mongo";
import type { Collection } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MongoHandledEventStore } from "~/mongo-handled-event.store";
import { createDatabase, dropDatabase, syncSchemas } from "./support/fixtures";
import { orderPlaced, type OrderPlaced } from "./support/order-events";

const HANDLER_NAME = "write-receipt";

describe("IdempotentEventHandler over MongoTransactionManager and MongoHandledEventStore", () => {
  let database: MongoDatabase;
  let receipts: Collection;
  let marks: Collection;
  let transactionManager: MongoTransactionManager;
  let store: MongoHandledEventStore;

  beforeEach(async () => {
    database = await createDatabase();
    await syncSchemas(database);
    const db = database.getDb();
    // Created up front: a transaction's snapshot does not see a collection
    // created after it.
    await db.createCollection("receipts");
    receipts = db.collection("receipts");
    marks = db.collection("handledEvents");
    transactionManager = new MongoTransactionManager(database.getClient());
    store = new MongoHandledEventStore(db);
  });

  afterEach(async () => {
    await dropDatabase(database);
  });

  /**
   * A bus whose one handler, wrapped, writes a receipt with the session of
   * the wrapper's transaction, then calls `afterWrite`. The receipt's `_id` is
   * the driver's, so that a second run of the handler writes a second one.
   */
  function receiptBus(afterWrite: () => void = () => undefined): {
    bus: SequentialEventBus<OrderPlaced>;
    runs: string[];
  } {
    const runs: string[] = [];
    const handler: TransactionalEventHandler<OrderPlaced, MongoTransaction> = {
      handle: async (event, { session }) => {
        runs.push(event.eventId);
        await receipts.insertOne(
          { eventId: event.eventId, orderId: event.payload.orderId },
          { session },
        );
        afterWrite();
      },
    };
    const bus = new SequentialEventBus<OrderPlaced>();
    bus.subscribe(
      "order.placed",
      new IdempotentEventHandler(handler, {
        name: HANDLER_NAME,
        transactionManager,
        store,
      }),
    );
    return { bus, runs };
  }

  async function receiptsWritten(): Promise<unknown[]> {
    return receipts.find({}, { projection: { _id: 0 } }).toArray();
  }

  it("writes once for the same event published twice, with one mark", async () => {
    const { bus, runs } = receiptBus();
    const event = orderPlaced("event-1");

    await bus.publish(event);
    await bus.publish(event);

    expect(runs).toEqual(["event-1"]);
    expect(await receiptsWritten()).toEqual([
      { eventId: "event-1", orderId: "order-of-event-1" },
    ]);
    expect(await marks.find().toArray()).toEqual([
      {
        _id: { eventId: "event-1", handlerName: HANDLER_NAME },
        handledAt: expect.any(Date),
      },
    ]);
  });

  it("writes once for the same event published twice concurrently", async () => {
    const { bus } = receiptBus();
    const event = orderPlaced("event-1");

    await Promise.all([bus.publish(event), bus.publish(event)]);

    expect(await receiptsWritten()).toEqual([
      { eventId: "event-1", orderId: "order-of-event-1" },
    ]);
    expect(await marks.countDocuments()).toBe(1);
  });

  it("leaves neither the write nor the mark when the handler throws after its write, and writes at the next delivery", async () => {
    const failure = new Error("the receipt could not be sent");
    let failing = true;
    const { bus, runs } = receiptBus(() => {
      if (failing) {
        failing = false;
        throw failure;
      }
    });
    const event = orderPlaced("event-1");

    let rejection: unknown;
    try {
      await bus.publish(event);
    } catch (error) {
      rejection = error;
    }

    expect(rejection).toMatchObject({
      code: "EVENT_HANDLERS_FAILED",
      details: {
        failures: [{ eventId: "event-1", eventName: "order.placed" }],
      },
    });
    expect((rejection as Error).cause).toBeInstanceOf(AggregateError);
    const thrown: unknown[] = ((rejection as Error).cause as AggregateError)
      .errors;
    expect(thrown).toHaveLength(1);
    expect(thrown[0]).toBe(failure);
    expect(await receipts.countDocuments()).toBe(0);
    expect(await marks.countDocuments()).toBe(0);

    await bus.publish(event);

    expect(runs).toEqual(["event-1", "event-1"]);
    expect(await receiptsWritten()).toEqual([
      { eventId: "event-1", orderId: "order-of-event-1" },
    ]);
    expect(await marks.find().toArray()).toEqual([
      {
        _id: { eventId: "event-1", handlerName: HANDLER_NAME },
        handledAt: expect.any(Date),
      },
    ]);
  });
});
