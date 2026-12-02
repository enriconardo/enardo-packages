import type { MongoSchema } from "@enardo/database-mongo";
import { validateRetention } from "./retention";

export interface HandledEventsSchemaOptions {
  /** Default "handledEvents". */
  readonly collectionName?: string;
  /**
   * How long a mark is kept, in seconds: an integer from 1 to 2_147_483_647.
   * Default 2_592_000 (30 days).
   */
  readonly retentionSeconds?: number;
}

/**
 * The schema of the handled-events collection: validator and index.
 *
 * @throws RangeError when `retentionSeconds` is not an integer from 1 to 2_147_483_647.
 */
export function handledEventsSchema(
  options?: HandledEventsSchemaOptions,
): MongoSchema {
  const retentionSeconds = validateRetention(options?.retentionSeconds);
  return {
    collectionName: options?.collectionName ?? "handledEvents",
    validation: {
      $jsonSchema: {
        bsonType: "object",
        required: ["_id", "handledAt"],
        additionalProperties: false,
        properties: {
          _id: {
            bsonType: "object",
            required: ["eventId", "handlerName"],
            additionalProperties: false,
            properties: {
              eventId: { bsonType: "string" },
              handlerName: { bsonType: "string" },
            },
          },
          handledAt: { bsonType: "date" },
        },
      },
    },
    // The `_id` is the uniqueness of the mark: no other index.
    indexes: [
      {
        name: "handled_events_ttl",
        key: { handledAt: 1 },
        expireAfterSeconds: retentionSeconds,
      },
    ],
  };
}
