import { randomUUID } from "node:crypto";
import { MongoDatabase } from "@enardo/database-mongo";
import {
  MongoServerError,
  type Collection,
  type Document,
  type IndexDescriptionInfo,
} from "mongodb";
import { expect, inject } from "vitest";
import { handledEventsSchema } from "~/handled-events.schema";
import { outboxSchema } from "~/outbox.schema";

declare module "vitest" {
  export interface ProvidedContext {
    mongoUri: string;
  }
}

/** The URI of the replica set the global setup started. */
export function mongoUri(): string {
  return inject("mongoUri");
}

/** The name of a database for one test, so tests never see each other's documents. */
export function uniqueDbName(): string {
  return `test_${randomUUID().replaceAll("-", "")}`;
}

/** A connected `MongoDatabase` on a database of its own. */
export async function createDatabase(): Promise<MongoDatabase> {
  const database = new MongoDatabase({
    dbUri: mongoUri(),
    dbName: uniqueDbName(),
  });
  await database.connect();
  return database;
}

/**
 * Creates the collections of the two schemas, default options, as an app
 * does before its first transaction: a transaction's snapshot does not see a
 * collection created after it.
 *
 * Apart from {@link createDatabase}, so that a test whose sync rejects still
 * has the database to drop.
 */
export async function syncSchemas(database: MongoDatabase): Promise<void> {
  await database.syncSchema([outboxSchema(), handledEventsSchema()]);
}

/** Drops the test's database and disconnects. */
export async function dropDatabase(database: MongoDatabase): Promise<void> {
  try {
    await database.getDb().dropDatabase();
  } finally {
    await database.disconnect();
  }
}

/** The indexes of a collection, as the server lists them. */
export async function listIndexes(
  collection: Collection<Document>,
): Promise<IndexDescriptionInfo[]> {
  // The driver types the cursor's documents as `any`.
  return (await collection.listIndexes().toArray()) as IndexDescriptionInfo[];
}

/** Asserts that a write rejects because the collection's validator refuses the document (121). */
export async function expectRefusedByValidator(
  write: Promise<unknown>,
): Promise<void> {
  let rejection: unknown;
  try {
    await write;
  } catch (error) {
    rejection = error;
  }

  expect(rejection, "the write's rejection").toBeInstanceOf(MongoServerError);
  expect(rejection).toMatchObject({ code: 121 });
}

/** Asserts that `syncSchema` rejects with the conflict of a changed index: an `Error` whose `cause` is the server's 85. */
export async function expectIndexConflict(
  sync: Promise<unknown>,
): Promise<void> {
  let rejection: unknown;
  try {
    await sync;
  } catch (error) {
    rejection = error;
  }

  expect(rejection, "syncSchema() rejection").toBeInstanceOf(Error);
  expect((rejection as Error).cause).toBeInstanceOf(MongoServerError);
  expect((rejection as Error).cause).toMatchObject({
    code: 85,
    codeName: "IndexOptionsConflict",
  });
}
