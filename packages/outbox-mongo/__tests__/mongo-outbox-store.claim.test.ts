import type { MongoDatabase } from "@enardo/database-mongo";
import type { Event } from "@enardo/events";
import type { ClaimedOutboxMessage } from "@enardo/outbox";
import { MongoTransactionManager } from "@enardo/transaction-manager-mongo";
import type { Collection, Document } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MongoOutboxStore } from "~/mongo-outbox.store";
import {
  createDatabase,
  dropDatabase,
  listIndexes,
  syncSchemas,
} from "./support/fixtures";

type OrderPlaced = Event<{ orderId: string }, "order.placed">;

/** An outbox document, keyed by its `eventId`. */
type OutboxDocument = Document & { _id: string };

const LEASE = 30_000;

/** A new `ObjectId`'s hex string: the lease's token. */
const TOKEN = /^[0-9a-f]{24}$/;

const t0 = new Date("2026-12-01T10:00:00.000Z");

function at(milliseconds: number): Date {
  return new Date(t0.getTime() + milliseconds);
}

function orderPlaced(eventId: string, occurredAt: Date = t0): OrderPlaced {
  return {
    eventId,
    eventName: "order.placed",
    payload: { orderId: `order-of-${eventId}` },
    occurredAt,
  };
}

describe("MongoOutboxStore: claim, markDispatched, reschedule", () => {
  let database: MongoDatabase;
  let outbox: Collection<OutboxDocument>;
  let transactionManager: MongoTransactionManager;
  let store: MongoOutboxStore<OrderPlaced>;

  beforeEach(async () => {
    database = await createDatabase();
    await syncSchemas(database);
    outbox = database.getDb().collection<OutboxDocument>("outbox");
    transactionManager = new MongoTransactionManager(database.getClient());
    store = new MongoOutboxStore<OrderPlaced>(database.getDb());
  });

  afterEach(async () => {
    await dropDatabase(database);
  });

  async function appendCommitted(
    ...events: readonly OrderPlaced[]
  ): Promise<void> {
    await transactionManager.runInTransaction((transaction) =>
      store.append(events, transaction),
    );
  }

  async function document(eventId: string): Promise<Document | null> {
    return outbox.findOne({ _id: eventId });
  }

  /** Claims a message that must be due at `now`. */
  async function claimDue(
    now: Date,
    leaseDuration: number = LEASE,
  ): Promise<ClaimedOutboxMessage<OrderPlaced>> {
    const message = await store.claim({ now, leaseDuration });
    if (message === null) {
      expect.fail(`no message claimed at ${now.toISOString()}`);
    }
    return message;
  }

  describe("claim", () => {
    it("resolves null on an empty outbox", async () => {
      expect(await store.claim({ now: t0, leaseDuration: LEASE })).toBeNull();
    });

    it("resolves null on a message due later, and leaves it as it was", async () => {
      await appendCommitted(orderPlaced("event-1", at(1)));
      const before = await document("event-1");

      expect(await store.claim({ now: t0, leaseDuration: LEASE })).toBeNull();
      expect(await document("event-1")).toEqual(before);
    });

    it("resolves null on a message leased until later", async () => {
      await appendCommitted(orderPlaced("event-1"));
      await claimDue(t0);

      expect(
        await store.claim({ now: at(LEASE - 1), leaseDuration: LEASE }),
      ).toBeNull();
      expect(await document("event-1")).toMatchObject({ attempts: 1 });
    });

    it("claims a message due now: attempts 1 and a lease until now + leaseDuration", async () => {
      await appendCommitted(orderPlaced("event-1"));

      const message = await store.claim({ now: t0, leaseDuration: LEASE });

      expect(message).toEqual({
        eventId: "event-1",
        eventName: "order.placed",
        payload: { orderId: "order-of-event-1" },
        occurredAt: t0,
        status: "pending",
        attempts: 1,
        nextAttemptAt: t0,
        lease: { token: expect.stringMatching(TOKEN), expiresAt: at(LEASE) },
      });
      expect(message?.dispatchedAt).toBeUndefined();
      expect(await document("event-1")).toEqual({
        _id: "event-1",
        eventName: "order.placed",
        payload: { orderId: "order-of-event-1" },
        occurredAt: t0,
        status: "pending",
        attempts: 1,
        nextAttemptAt: t0,
        lease: { token: message?.lease.token, expiresAt: at(LEASE) },
      });
    });

    it("claims the earliest nextAttemptAt first, whatever order the collection holds", async () => {
      // A collection with neither the schema's validator nor its indexes: a
      // scan of `outbox_due` would return the messages in `nextAttemptAt`
      // order with no sort, where a collection scan returns them in the
      // order they were inserted, the latest due first.
      await database.getDb().createCollection("unindexedOutbox");
      const unindexed = new MongoOutboxStore<OrderPlaced>(database.getDb(), {
        collectionName: "unindexedOutbox",
      });
      await transactionManager.runInTransaction((transaction) =>
        unindexed.append(
          [
            orderPlaced("later", at(2_000)),
            orderPlaced("earliest", t0),
            orderPlaced("middle", at(1_000)),
          ],
          transaction,
        ),
      );
      const indexes = await listIndexes(
        database.getDb().collection("unindexedOutbox"),
      );
      expect(indexes.map((index) => index.name)).toEqual(["_id_"]);

      const now = at(5_000);
      const claim = () => unindexed.claim({ now, leaseDuration: LEASE });
      expect((await claim())?.eventId).toBe("earliest");
      expect((await claim())?.eventId).toBe("middle");
      expect((await claim())?.eventId).toBe("later");
      expect(await claim()).toBeNull();
    });

    it("gives one message to one of two concurrent claims, null to the other", async () => {
      // Open connections up front, so that the two claims run at once instead
      // of the second waiting for a connection while the first ends.
      await Promise.all(
        Array.from({ length: 5 }, () => outbox.countDocuments()),
      );

      for (let trial = 0; trial < 20; trial += 1) {
        const eventId = `event-${String(trial)}`;
        await appendCommitted(orderPlaced(eventId));

        // The messages of the earlier trials are leased: only this one is due.
        const claims = await Promise.all([
          store.claim({ now: t0, leaseDuration: LEASE }),
          store.claim({ now: t0, leaseDuration: LEASE }),
        ]);

        expect(
          claims.map((claim) => claim?.eventId ?? null).sort(),
          `trial ${String(trial)}`,
        ).toEqual([eventId, null]);
        expect(await document(eventId)).toMatchObject({ attempts: 1 });
      }
    });

    it("never claims a dispatched message", async () => {
      await appendCommitted(orderPlaced("event-1"));
      await store.markDispatched(await claimDue(t0), at(10));

      expect(
        await store.claim({ now: at(10 * LEASE), leaseDuration: LEASE }),
      ).toBeNull();
    });
  });

  describe("an expired lease", () => {
    it("is claimed again with a new token, and the old token's writes resolve false and change nothing", async () => {
      await appendCommitted(orderPlaced("event-1"));
      const first = await claimDue(t0, 1_000);

      // Expired at its expiresAt: the claim's filter is `expiresAt <= now`.
      const second = await store.claim({
        now: at(1_000),
        leaseDuration: 1_000,
      });

      expect(second).toMatchObject({
        eventId: "event-1",
        attempts: 2,
        lease: { token: expect.stringMatching(TOKEN), expiresAt: at(2_000) },
      });
      expect(second?.lease.token).not.toBe(first.lease.token);

      const before = await document("event-1");

      expect(await store.markDispatched(first, at(1_500))).toBe(false);
      expect(await document("event-1")).toEqual(before);
      expect(await store.reschedule(first, at(60_000))).toBe(false);
      expect(await document("event-1")).toEqual(before);
      expect(before).toMatchObject({
        status: "pending",
        attempts: 2,
        lease: { token: second?.lease.token },
      });
    });
  });

  describe("markDispatched", () => {
    it("marks the message dispatched at the given date and clears its lease", async () => {
      await appendCommitted(orderPlaced("event-1"));
      const message = await claimDue(t0);

      expect(await store.markDispatched(message, at(250))).toBe(true);

      expect(await document("event-1")).toEqual({
        _id: "event-1",
        eventName: "order.placed",
        payload: { orderId: "order-of-event-1" },
        occurredAt: t0,
        status: "dispatched",
        attempts: 1,
        nextAttemptAt: t0,
        lease: null,
        dispatchedAt: at(250),
      });
    });
  });

  describe("reschedule", () => {
    it("clears the lease and makes the message due at the given date", async () => {
      await appendCommitted(orderPlaced("event-1"));
      const message = await claimDue(t0);

      expect(await store.reschedule(message, at(60_000))).toBe(true);

      const rescheduled = await document("event-1");
      expect(rescheduled).toEqual({
        _id: "event-1",
        eventName: "order.placed",
        payload: { orderId: "order-of-event-1" },
        occurredAt: t0,
        status: "pending",
        attempts: 1,
        nextAttemptAt: at(60_000),
        lease: null,
      });
      expect(rescheduled).not.toHaveProperty("dispatchedAt");

      expect(
        await store.claim({ now: at(59_999), leaseDuration: LEASE }),
      ).toBeNull();
      expect(await claimDue(at(60_000))).toMatchObject({
        eventId: "event-1",
        attempts: 2,
        nextAttemptAt: at(60_000),
      });
    });
  });
});
