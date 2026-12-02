import type { MongoDatabase } from "@enardo/database-mongo";
import { SequentialEventBus } from "@enardo/events";
import {
  OutboxRelay,
  RelayWakingUnitOfWork,
  type OutboxLogger,
  type OutboxRelayOptions,
} from "@enardo/outbox";
import {
  MongoTransactionManager,
  type MongoTransaction,
} from "@enardo/transaction-manager-mongo";
import { TransactionalUnitOfWork } from "@enardo/uow-repository";
import type { Collection, Db, Document } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MongoOutboxStore } from "~/mongo-outbox.store";
import { createDatabase, dropDatabase, syncSchemas } from "./support/fixtures";
import { orderPlaced, type OrderPlaced } from "./support/order-events";
import { AggregateWrites } from "./support/unit-of-work";

/** An outbox document, keyed by its `eventId`. */
type OutboxDocument = Document & { _id: string };

const HOUR = 3_600_000;

/**
 * How long a test waits for the relays to reach a state. Seconds more than a
 * delivery takes: the relays read the real clock, which can step back by
 * seconds when the host resyncs the container's, and a rescheduled message
 * waits out the step.
 */
const WAIT = { timeout: 10_000, interval: 10 };

/** A logger that keeps what the relay logs. */
class RecordingLogger implements OutboxLogger {
  readonly debugs: { message: string; metadata?: Record<string, unknown> }[] =
    [];
  readonly warns: { message: string; metadata?: Record<string, unknown> }[] =
    [];

  debug(message: string, metadata?: Record<string, unknown>): void {
    this.debugs.push({ message, metadata });
  }

  warn(message: string, metadata?: Record<string, unknown>): void {
    this.warns.push({ message, metadata });
  }
}

// Above WAIT, so that a wait that runs out reports its own assertion.
describe("OutboxRelay over MongoOutboxStore", { timeout: 15_000 }, () => {
  let database: MongoDatabase;
  let db: Db;
  let outbox: Collection<OutboxDocument>;
  let orders: Collection;
  let transactionManager: MongoTransactionManager;
  /** Every relay a test started, stopped after it. */
  let relays: OutboxRelay<OrderPlaced>[];

  beforeEach(async () => {
    relays = [];
    database = await createDatabase();
    await syncSchemas(database);
    db = database.getDb();
    // Created up front: a transaction's snapshot does not see a collection
    // created after it.
    await db.createCollection("orders");
    outbox = db.collection<OutboxDocument>("outbox");
    orders = db.collection("orders");
    transactionManager = new MongoTransactionManager(database.getClient());
  });

  afterEach(async () => {
    try {
      await Promise.all(relays.map((relay) => relay.stop()));
    } finally {
      await dropDatabase(database);
    }
  });

  /** Creates a relay and starts it; the test's teardown stops it. */
  function startRelay(
    options: OutboxRelayOptions<OrderPlaced>,
  ): OutboxRelay<OrderPlaced> {
    const relay = new OutboxRelay<OrderPlaced>(options);
    relays.push(relay);
    relay.start();
    return relay;
  }

  /** Appends `events` in a transaction of their own, committed. */
  async function appendCommitted(
    store: MongoOutboxStore<OrderPlaced>,
    ...events: readonly OrderPlaced[]
  ): Promise<void> {
    await transactionManager.runInTransaction((transaction) =>
      store.append(events, transaction),
    );
  }

  /** Waits until the message of `eventId` is dispatched. */
  async function dispatched(eventId: string): Promise<OutboxDocument> {
    return vi.waitFor(async () => {
      const document = await outbox.findOne({ _id: eventId });
      expect(document).toMatchObject({ status: "dispatched" });
      return document as OutboxDocument;
    }, WAIT);
  }

  it("delivers the event of a RelayWakingUnitOfWork after its execute resolves, without waiting for the sweep, and marks it dispatched", async () => {
    const store = new MongoOutboxStore<OrderPlaced>(db);
    const claim = vi.spyOn(store, "claim");
    let executeResolved = false;
    const deliveries: { event: OrderPlaced; executeResolved: boolean }[] = [];
    const bus = new SequentialEventBus<OrderPlaced>();
    bus.subscribe("order.placed", {
      handle: (event) => {
        deliveries.push({ event, executeResolved });
        return Promise.resolve();
      },
    });
    const relay = startRelay({ store, bus, sweepInterval: HOUR });

    // The round of start() finds the outbox empty: once its claim has
    // resolved, only the wake can deliver the event within the test.
    await vi.waitFor(() => {
      expect(claim).toHaveBeenCalledTimes(1);
    }, WAIT);
    expect(await claim.mock.results[0]?.value).toBeNull();

    const event = orderPlaced("event-1");
    const inner = new TransactionalUnitOfWork<MongoTransaction, OrderPlaced>(
      transactionManager,
      {
        onEvents: (events, transaction) => store.append(events, transaction),
      },
    );
    const writes = new AggregateWrites<OrderPlaced>(orders);
    writes.add({ _id: "order-1" }, [event]);
    inner.register(writes);
    const unitOfWork = new RelayWakingUnitOfWork(inner, relay);

    const result = await unitOfWork.execute(() => Promise.resolve("placed"));
    executeResolved = true;

    expect(result).toBe("placed");
    const document = await dispatched("event-1");
    expect(deliveries).toEqual([{ event, executeResolved: true }]);
    expect(document).toMatchObject({
      status: "dispatched",
      attempts: 1,
      lease: null,
      dispatchedAt: expect.any(Date),
    });
    expect(await orders.find().toArray()).toEqual([{ _id: "order-1" }]);
  });

  it("delivers a message whose handler fails twice 3 times, on real timers, then marks it dispatched with attempts 3", async () => {
    const store = new MongoOutboxStore<OrderPlaced>(db);
    await appendCommitted(store, orderPlaced("event-1"));
    const delivered: string[] = [];
    const bus = new SequentialEventBus<OrderPlaced>();
    bus.subscribe("order.placed", {
      handle: (event) => {
        delivered.push(event.eventId);
        return delivered.length <= 2
          ? Promise.reject(
              new Error(`delivery ${String(delivered.length)} failed`),
            )
          : Promise.resolve();
      },
    });
    const logger = new RecordingLogger();

    // The rescheduled message is due 5 to 20 ms after its failure: the round
    // that failed it may claim it again, or the next sweep does.
    startRelay({
      store,
      bus,
      logger,
      sweepInterval: 20,
      backoff: { baseDelay: 10, maxDelay: 20 },
    });

    const document = await dispatched("event-1");
    expect(delivered).toEqual(["event-1", "event-1", "event-1"]);
    expect(document).toMatchObject({
      status: "dispatched",
      attempts: 3,
      lease: null,
      dispatchedAt: expect.any(Date),
    });
    expect(logger.warns.map(({ metadata }) => metadata)).toEqual([
      expect.objectContaining({
        eventId: "event-1",
        eventName: "order.placed",
        attempts: 1,
      }),
      expect.objectContaining({
        eventId: "event-1",
        eventName: "order.placed",
        attempts: 2,
      }),
    ]);
  });

  it("delivers each of 20 events exactly once with two relays on one outbox", async () => {
    const events = Array.from({ length: 20 }, (_, index) =>
      orderPlaced(`event-${String(index + 1).padStart(2, "0")}`),
    );
    await appendCommitted(new MongoOutboxStore<OrderPlaced>(db), ...events);
    const delivered: string[] = [];
    for (let instance = 0; instance < 2; instance++) {
      const bus = new SequentialEventBus<OrderPlaced>();
      bus.subscribe("order.placed", {
        handle: (event) => {
          delivered.push(event.eventId);
          return Promise.resolve();
        },
      });
      startRelay({
        store: new MongoOutboxStore<OrderPlaced>(db),
        bus,
        sweepInterval: HOUR,
      });
    }

    await vi.waitFor(async () => {
      expect(await outbox.countDocuments({ status: "dispatched" })).toBe(20);
    }, WAIT);
    // Stopped before the count of deliveries: a delivery still running ends
    // first.
    await Promise.all(relays.map((relay) => relay.stop()));

    expect([...delivered].sort()).toEqual(events.map(({ eventId }) => eventId));
  });
});
