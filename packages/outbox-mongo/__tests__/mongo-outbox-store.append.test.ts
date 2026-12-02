import type { MongoDatabase } from "@enardo/database-mongo";
import type { Event } from "@enardo/events";
import {
  MongoTransactionManager,
  type MongoTransaction,
} from "@enardo/transaction-manager-mongo";
import { TransactionalUnitOfWork } from "@enardo/uow-repository";
import {
  MongoServerError,
  type Collection,
  type Db,
  type Document,
} from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MongoOutboxStore } from "~/mongo-outbox.store";
import { outboxSchema } from "~/outbox.schema";
import { createDatabase, dropDatabase, syncSchemas } from "./support/fixtures";
import { AggregateWrites } from "./support/unit-of-work";

type OrderPlaced = Event<{ orderId: string; total: number }, "order.placed">;
type OrderShipped = Event<{ orderId: string }, "order.shipped">;
type OrderEvent = OrderPlaced | OrderShipped;

/** An outbox document, keyed by its `eventId`. */
type OutboxDocument = Document & { _id: string };

const placedAt = new Date("2026-12-01T10:00:00.000Z");
const shippedAt = new Date("2026-12-01T10:05:00.000Z");

function orderPlaced(eventId: string, orderId: string): OrderPlaced {
  return {
    eventId,
    eventName: "order.placed",
    payload: { orderId, total: 42 },
    occurredAt: placedAt,
  };
}

function orderShipped(eventId: string, orderId: string): OrderShipped {
  return {
    eventId,
    eventName: "order.shipped",
    payload: { orderId },
    occurredAt: shippedAt,
  };
}

describe("MongoOutboxStore.append", () => {
  let database: MongoDatabase;
  let db: Db;
  let outbox: Collection<OutboxDocument>;
  let orders: Collection;
  let transactionManager: MongoTransactionManager;
  let store: MongoOutboxStore<OrderEvent>;

  beforeEach(async () => {
    database = await createDatabase();
    await syncSchemas(database);
    db = database.getDb();
    // Created up front: a transaction's snapshot does not see a collection
    // created after it.
    await db.createCollection("orders");
    outbox = db.collection<OutboxDocument>("outbox");
    orders = db.collection("orders");
    transactionManager = new MongoTransactionManager(database.getClient());
    store = new MongoOutboxStore<OrderEvent>(db);
  });

  afterEach(async () => {
    await dropDatabase(database);
  });

  /**
   * A unit of work whose `onEvents` is `append` (`afterAppend` runs after
   * it), with one order to insert and the events the order raised.
   */
  function orderUnitOfWork(
    order: { _id: string },
    events: readonly OrderEvent[],
    afterAppend: () => void = () => undefined,
  ): TransactionalUnitOfWork<MongoTransaction, OrderEvent> {
    const unitOfWork = new TransactionalUnitOfWork<
      MongoTransaction,
      OrderEvent
    >(transactionManager, {
      onEvents: async (pending, transaction) => {
        await store.append(pending, transaction);
        afterAppend();
      },
    });
    const writes = new AggregateWrites<OrderEvent>(orders);
    writes.add(order, events);
    unitOfWork.register(writes);
    return unitOfWork;
  }

  async function outboxDocuments(): Promise<unknown[]> {
    return outbox.find().sort({ _id: 1 }).toArray();
  }

  it("writes the events of a committed unit of work as pending messages, due at their occurredAt", async () => {
    const unitOfWork = orderUnitOfWork({ _id: "order-1" }, [
      orderPlaced("event-1", "order-1"),
      orderShipped("event-2", "order-1"),
    ]);

    await unitOfWork.execute(async () => undefined);

    const documents = await outboxDocuments();
    expect(documents).toEqual([
      {
        _id: "event-1",
        eventName: "order.placed",
        payload: { orderId: "order-1", total: 42 },
        occurredAt: placedAt,
        status: "pending",
        attempts: 0,
        nextAttemptAt: placedAt,
        lease: null,
      },
      {
        _id: "event-2",
        eventName: "order.shipped",
        payload: { orderId: "order-1" },
        occurredAt: shippedAt,
        status: "pending",
        attempts: 0,
        nextAttemptAt: shippedAt,
        lease: null,
      },
    ]);
    for (const document of documents) {
      expect(document).not.toHaveProperty("dispatchedAt");
      expect((document as { occurredAt: unknown }).occurredAt).toBeInstanceOf(
        Date,
      );
    }
    expect(await orders.countDocuments()).toBe(1);
  });

  it("stores only the four fields of Event of an event that has more", async () => {
    const traced = { ...orderPlaced("event-1", "order-1"), traceId: "t-1" };

    await transactionManager.runInTransaction((transaction) =>
      store.append([traced], transaction),
    );

    expect(await outboxDocuments()).toEqual([
      {
        _id: "event-1",
        eventName: "order.placed",
        payload: { orderId: "order-1", total: 42 },
        occurredAt: placedAt,
        status: "pending",
        attempts: 0,
        nextAttemptAt: placedAt,
        lease: null,
      },
    ]);
  });

  it("writes nothing for an empty list", async () => {
    await transactionManager.runInTransaction((transaction) =>
      store.append([], transaction),
    );

    expect(await outbox.countDocuments()).toBe(0);
  });

  it("stores an undefined payload as absent, and drops an undefined field of the payload", async () => {
    const events = new MongoOutboxStore(db);
    const earlier = new Date("2026-12-01T09:00:00.000Z");
    await transactionManager.runInTransaction((transaction) =>
      events.append(
        [
          {
            eventId: "no-payload",
            eventName: "order.archived",
            payload: undefined,
            occurredAt: earlier,
          },
          {
            eventId: "sparse-payload",
            eventName: "order.noted",
            payload: { a: undefined, b: 1 },
            occurredAt: placedAt,
          },
        ],
        transaction,
      ),
    );

    expect(await outbox.findOne({ _id: "no-payload" })).not.toHaveProperty(
      "payload",
    );

    const now = new Date("2026-12-02T00:00:00.000Z");
    const first = await events.claim({ now, leaseDuration: 30_000 });
    const second = await events.claim({ now, leaseDuration: 30_000 });

    expect(first?.eventId).toBe("no-payload");
    expect(first?.payload).toBeUndefined();
    expect(second?.eventId).toBe("sparse-payload");
    expect(second?.payload).toEqual({ b: 1 });
    expect(Object.keys(second?.payload as object)).toEqual(["b"]);
  });

  it("leaves neither the messages nor the aggregate's write when onEvents throws after append", async () => {
    const failure = new Error("bookkeeping failed");
    const unitOfWork = orderUnitOfWork(
      { _id: "order-1" },
      [orderPlaced("event-1", "order-1"), orderShipped("event-2", "order-1")],
      () => {
        throw failure;
      },
    );

    await expect(unitOfWork.execute(async () => undefined)).rejects.toBe(
      failure,
    );

    expect(await outbox.countDocuments()).toBe(0);
    expect(await orders.countDocuments()).toBe(0);
  });

  it("rejects an event whose eventId is already in the outbox with the driver's error, writing nothing", async () => {
    await orderUnitOfWork({ _id: "order-1" }, [
      orderPlaced("event-1", "order-1"),
    ]).execute(async () => undefined);
    const before = await outboxDocuments();

    let rejection: unknown;
    try {
      await orderUnitOfWork({ _id: "order-2" }, [
        orderPlaced("event-2", "order-2"),
        orderShipped("event-1", "order-2"),
      ]).execute(async () => undefined);
    } catch (error) {
      rejection = error;
    }

    expect(rejection, "the unit of work's rejection").toBeInstanceOf(
      MongoServerError,
    );
    expect(rejection).toMatchObject({ code: 11000 });
    expect(await outboxDocuments()).toEqual(before);
    expect(await orders.find().toArray()).toEqual([{ _id: "order-1" }]);
  });

  it("writes to the collection its options name", async () => {
    await database.syncSchema([
      outboxSchema({ collectionName: "orderOutbox" }),
    ]);
    const named = new MongoOutboxStore<OrderEvent>(db, {
      collectionName: "orderOutbox",
    });

    await transactionManager.runInTransaction((transaction) =>
      named.append([orderPlaced("event-1", "order-1")], transaction),
    );

    expect(await db.collection("orderOutbox").find().toArray()).toMatchObject([
      { _id: "event-1", status: "pending" },
    ]);
    expect(await outbox.countDocuments()).toBe(0);
  });
});
