import type { MongoDatabase } from "@enardo/database-mongo";
import type { Collection, Document, IndexDescriptionInfo } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { outboxSchema } from "~/outbox.schema";
import {
  createDatabase,
  dropDatabase,
  expectIndexConflict,
  expectRefusedByValidator,
  listIndexes,
  syncSchemas,
} from "./support/fixtures";

const THIRTY_DAYS = 2_592_000;

/** The largest `expireAfterSeconds` the server takes: a 32-bit integer. */
const MAX_RETENTION = 2_147_483_647;

const occurredAt = new Date("2026-12-01T10:00:00.000Z");

/** A pending message as `append` writes it: no `dispatchedAt`. */
function pendingMessage(overrides: Document = {}): Document {
  return {
    _id: "event-1",
    eventName: "order.placed",
    payload: { orderId: "order-1" },
    occurredAt,
    status: "pending",
    attempts: 0,
    nextAttemptAt: occurredAt,
    lease: null,
    ...overrides,
  };
}

/** The message with no `payload` key: the driver's default would store an `undefined` as `null`. */
function withoutPayload(message: Document): Document {
  const rest = { ...message };
  delete rest.payload;
  return rest;
}

function indexNamed(
  indexes: readonly IndexDescriptionInfo[],
  name: string,
): IndexDescriptionInfo | undefined {
  return indexes.find((index) => index.name === name);
}

describe("outboxSchema", () => {
  it("defaults to the collection 'outbox' and a 30-day TTL on dispatchedAt", () => {
    const schema = outboxSchema();

    expect(schema.collectionName).toBe("outbox");
    const indexes = schema.indexes ?? [];
    expect(indexes.map((index) => index.name).sort()).toEqual([
      "outbox_dispatched_ttl",
      "outbox_due",
    ]);
    expect(
      indexes.find((index) => index.name === "outbox_dispatched_ttl"),
    ).toMatchObject({
      key: { dispatchedAt: 1 },
      expireAfterSeconds: THIRTY_DAYS,
    });
  });

  it("has the due index on nextAttemptAt, partial on the pending messages", () => {
    const due = (outboxSchema().indexes ?? []).find(
      (index) => index.name === "outbox_due",
    );

    expect(due).toMatchObject({
      key: { nextAttemptAt: 1 },
      partialFilterExpression: { status: "pending" },
    });
    expect(due?.expireAfterSeconds).toBeUndefined();
  });

  it("takes the collection's name and the retention from its options", () => {
    const schema = outboxSchema({ retentionSeconds: 60, collectionName: "x" });

    expect(schema.collectionName).toBe("x");
    expect(
      (schema.indexes ?? []).find(
        (index) => index.name === "outbox_dispatched_ttl",
      ),
    ).toMatchObject({ key: { dispatchedAt: 1 }, expireAfterSeconds: 60 });
  });

  it("accepts the largest retention the server takes", () => {
    const schema = outboxSchema({ retentionSeconds: MAX_RETENTION });

    expect(
      (schema.indexes ?? []).find(
        (index) => index.name === "outbox_dispatched_ttl",
      ),
    ).toMatchObject({ expireAfterSeconds: MAX_RETENTION });
  });

  it.each([0, -1, 1.5, Number.NaN, MAX_RETENTION + 1])(
    "throws RangeError for retentionSeconds %s",
    (retentionSeconds) => {
      expect(() => outboxSchema({ retentionSeconds })).toThrow(RangeError);
    },
  );
});

describe("outboxSchema on MongoDB", () => {
  let database: MongoDatabase;
  let outbox: Collection;

  beforeEach(async () => {
    database = await createDatabase();
    await syncSchemas(database);
    outbox = database.getDb().collection("outbox");
  });

  afterEach(async () => {
    await dropDatabase(database);
  });

  describe("the indexes", () => {
    it("are created by syncSchema with their options", async () => {
      const indexes = await listIndexes(outbox);

      expect(indexNamed(indexes, "outbox_dispatched_ttl")).toMatchObject({
        key: { dispatchedAt: 1 },
        expireAfterSeconds: THIRTY_DAYS,
      });
      expect(indexNamed(indexes, "outbox_due")).toMatchObject({
        key: { nextAttemptAt: 1 },
        partialFilterExpression: { status: "pending" },
      });
    });

    it("are left as they are by a second syncSchema", async () => {
      const before = await listIndexes(outbox);

      await database.syncSchema([outboxSchema()]);

      expect(await listIndexes(outbox)).toEqual(before);
    });

    it("take the largest retention when synced", async () => {
      await database.syncSchema([
        outboxSchema({
          collectionName: "outboxMaxRetention",
          retentionSeconds: MAX_RETENTION,
        }),
      ]);

      const indexes = await listIndexes(
        database.getDb().collection("outboxMaxRetention"),
      );
      expect(indexNamed(indexes, "outbox_dispatched_ttl")).toMatchObject({
        key: { dispatchedAt: 1 },
        expireAfterSeconds: MAX_RETENTION,
      });
    });

    it("make a sync with another retention reject, the TTL left as it was", async () => {
      await expectIndexConflict(
        database.syncSchema([outboxSchema({ retentionSeconds: 60 })]),
      );

      const indexes = await listIndexes(outbox);
      expect(indexNamed(indexes, "outbox_dispatched_ttl")).toMatchObject({
        expireAfterSeconds: THIRTY_DAYS,
      });
    });
  });

  describe("the validator", () => {
    it("accepts a pending message with no dispatchedAt", async () => {
      await outbox.insertOne(pendingMessage());

      expect(await outbox.countDocuments()).toBe(1);
    });

    it("accepts a dispatched message, a leased one, and a payload of any type or none", async () => {
      await outbox.insertMany([
        pendingMessage({
          _id: "dispatched",
          status: "dispatched",
          attempts: 1,
          dispatchedAt: new Date(),
        }),
        pendingMessage({
          _id: "leased",
          attempts: 1,
          lease: { token: "token-1", expiresAt: new Date() },
        }),
        pendingMessage({ _id: "string-payload", payload: "text" }),
        pendingMessage({ _id: "array-payload", payload: [1, null, "a"] }),
        pendingMessage({ _id: "null-payload", payload: null }),
        withoutPayload(pendingMessage({ _id: "no-payload" })),
      ]);

      expect(await outbox.countDocuments()).toBe(6);
    });

    it("refuses a message with an extra field", async () => {
      await expectRefusedByValidator(
        outbox.insertOne(pendingMessage({ extra: 1 })),
      );
    });

    it("refuses a lease with an extra field", async () => {
      await expectRefusedByValidator(
        outbox.insertOne(
          pendingMessage({
            attempts: 1,
            lease: { token: "token-1", expiresAt: new Date(), owner: "a" },
          }),
        ),
      );
    });

    it("refuses a dispatchedAt of null", async () => {
      await expectRefusedByValidator(
        outbox.insertOne(pendingMessage({ dispatchedAt: null })),
      );
    });

    it("refuses a status other than pending or dispatched", async () => {
      await expectRefusedByValidator(
        outbox.insertOne(pendingMessage({ status: "failed" })),
      );
    });

    it("refuses negative attempts", async () => {
      await expectRefusedByValidator(
        outbox.insertOne(pendingMessage({ attempts: -1 })),
      );
    });
  });
});
