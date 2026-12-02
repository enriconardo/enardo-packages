import type { MongoDatabase } from "@enardo/database-mongo";
import type { Collection, Document } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handledEventsSchema } from "~/handled-events.schema";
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

/** A mark as `markHandled` writes it. */
function mark(overrides: Document = {}): Document {
  return {
    _id: { eventId: "event-1", handlerName: "send-receipt" },
    handledAt: new Date(),
    ...overrides,
  };
}

describe("handledEventsSchema", () => {
  it("defaults to the collection 'handledEvents' and a 30-day TTL on handledAt, its one index", () => {
    const schema = handledEventsSchema();

    expect(schema.collectionName).toBe("handledEvents");
    expect(schema.indexes).toHaveLength(1);
    expect(schema.indexes?.[0]).toMatchObject({
      name: "handled_events_ttl",
      key: { handledAt: 1 },
      expireAfterSeconds: THIRTY_DAYS,
    });
  });

  it("takes the collection's name and the retention from its options", () => {
    const schema = handledEventsSchema({
      retentionSeconds: 60,
      collectionName: "x",
    });

    expect(schema.collectionName).toBe("x");
    expect(schema.indexes?.[0]).toMatchObject({
      name: "handled_events_ttl",
      key: { handledAt: 1 },
      expireAfterSeconds: 60,
    });
  });

  it("accepts the largest retention the server takes", () => {
    const schema = handledEventsSchema({ retentionSeconds: MAX_RETENTION });

    expect(schema.indexes?.[0]).toMatchObject({
      name: "handled_events_ttl",
      expireAfterSeconds: MAX_RETENTION,
    });
  });

  it.each([0, -1, 1.5, Number.NaN, MAX_RETENTION + 1])(
    "throws RangeError for retentionSeconds %s",
    (retentionSeconds) => {
      expect(() => handledEventsSchema({ retentionSeconds })).toThrow(
        RangeError,
      );
    },
  );
});

describe("handledEventsSchema on MongoDB", () => {
  let database: MongoDatabase;
  let marks: Collection<Document>;

  beforeEach(async () => {
    database = await createDatabase();
    await syncSchemas(database);
    marks = database.getDb().collection("handledEvents");
  });

  afterEach(async () => {
    await dropDatabase(database);
  });

  describe("the indexes", () => {
    it("are created by syncSchema: the TTL beside _id_, no other", async () => {
      const indexes = await listIndexes(marks);

      expect(indexes.map((index) => index.name).sort()).toEqual([
        "_id_",
        "handled_events_ttl",
      ]);
      expect(
        indexes.find((index) => index.name === "handled_events_ttl"),
      ).toMatchObject({
        key: { handledAt: 1 },
        expireAfterSeconds: THIRTY_DAYS,
      });
    });

    it("are left as they are by a second syncSchema", async () => {
      const before = await listIndexes(marks);

      await database.syncSchema([handledEventsSchema()]);

      expect(await listIndexes(marks)).toEqual(before);
    });

    it("take the largest retention when synced", async () => {
      await database.syncSchema([
        handledEventsSchema({
          collectionName: "handledEventsMaxRetention",
          retentionSeconds: MAX_RETENTION,
        }),
      ]);

      const indexes = await listIndexes(
        database.getDb().collection("handledEventsMaxRetention"),
      );
      expect(
        indexes.find((index) => index.name === "handled_events_ttl"),
      ).toMatchObject({
        key: { handledAt: 1 },
        expireAfterSeconds: MAX_RETENTION,
      });
    });

    it("make a sync with another retention reject, the TTL left as it was", async () => {
      await expectIndexConflict(
        database.syncSchema([handledEventsSchema({ retentionSeconds: 60 })]),
      );

      const indexes = await listIndexes(marks);
      expect(
        indexes.find((index) => index.name === "handled_events_ttl"),
      ).toMatchObject({ expireAfterSeconds: THIRTY_DAYS });
    });
  });

  describe("the validator", () => {
    it("accepts a mark", async () => {
      await marks.insertOne(mark());

      expect(await marks.countDocuments()).toBe(1);
    });

    it("refuses a mark with an extra field", async () => {
      await expectRefusedByValidator(marks.insertOne(mark({ extra: 1 })));
    });

    it("refuses an _id with an extra key", async () => {
      await expectRefusedByValidator(
        marks.insertOne(
          mark({
            _id: {
              eventId: "event-1",
              handlerName: "send-receipt",
              extra: 1,
            },
          }),
        ),
      );
    });

    it("refuses an _id missing handlerName", async () => {
      await expectRefusedByValidator(
        marks.insertOne(mark({ _id: { eventId: "event-1" } })),
      );
    });
  });
});
