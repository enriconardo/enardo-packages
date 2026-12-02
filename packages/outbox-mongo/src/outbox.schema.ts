import type { MongoSchema } from "@enardo/database-mongo";
import { validateRetention } from "./retention";

export interface OutboxSchemaOptions {
  /** Default "outbox". */
  readonly collectionName?: string;
  /**
   * How long a dispatched message is kept, in seconds: an integer from 1 to 2_147_483_647.
   * Default 2_592_000 (30 days).
   */
  readonly retentionSeconds?: number;
}

/**
 * The schema of the outbox collection: validator and indexes.
 *
 * @throws RangeError when `retentionSeconds` is not an integer from 1 to 2_147_483_647.
 */
export function outboxSchema(options?: OutboxSchemaOptions): MongoSchema {
  const retentionSeconds = validateRetention(options?.retentionSeconds);
  return {
    collectionName: options?.collectionName ?? "outbox",
    validation: {
      $jsonSchema: {
        bsonType: "object",
        required: [
          "_id",
          "eventName",
          "occurredAt",
          "status",
          "attempts",
          "nextAttemptAt",
          "lease",
        ],
        additionalProperties: false,
        properties: {
          _id: { bsonType: "string" },
          eventName: { bsonType: "string" },
          // Any BSON type, and not required: `append` omits an undefined one.
          payload: {},
          occurredAt: { bsonType: "date" },
          status: { enum: ["pending", "dispatched"] },
          attempts: { bsonType: "int", minimum: 0 },
          nextAttemptAt: { bsonType: "date" },
          lease: {
            bsonType: ["object", "null"],
            required: ["token", "expiresAt"],
            additionalProperties: false,
            properties: {
              token: { bsonType: "string" },
              expiresAt: { bsonType: "date" },
            },
          },
          // Set only on dispatch: the TTL ignores a document without it.
          dispatchedAt: { bsonType: "date" },
        },
      },
    },
    indexes: [
      {
        name: "outbox_due",
        key: { nextAttemptAt: 1 },
        partialFilterExpression: { status: "pending" },
      },
      {
        name: "outbox_dispatched_ttl",
        key: { dispatchedAt: 1 },
        expireAfterSeconds: retentionSeconds,
      },
    ],
  };
}
