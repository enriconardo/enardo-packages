# @enardo/outbox-mongo

The Mongo schemas and stores of the outbox (`MongoOutboxStore`, `MongoHandledEventStore`, `outboxSchema()`, `handledEventsSchema()`). The relay and the ports are in `@enardo/outbox`. This file holds the facts about the driver and the server the stores rely on: each is covered by a test, except the TTL one, which is checked by hand; all are checked again on an upgrade of `mongodb` or of mongod (run the tests with `MONGOMS_VERSION=<version>` to try another mongod).

## Facts to check again on an upgrade

- **`findOneAndUpdate` returns the document itself**, without `includeResultMetadata`: `claim` reads the updated document (`returnDocument: "after"`) and `null` when none matched. A driver that returns the `{ value }` result again breaks `claim`.
- **`ignoreUndefined: true` on `insertMany`** omits an `undefined` payload, and an `undefined` field inside one. The driver's default stores `null`, which the message would read back changed. A claim reads an absent `payload` as `undefined`.
- **`$inc` keeps an `int`.** `attempts` is validated as `bsonType: "int"`; `$inc` of a JS number on an `int` field stays an `int`, and a driver or server that turns it into a `double` makes the validator refuse the claim.
- **The upsert's write conflict is retried.** Two transactions upserting one mark `_id` conflict (a `WriteConflict`, not a duplicate-key error, which would abort the transaction): `MongoTransactionManager` retries it through `withTransaction`, and the retry finds the mark and resolves `false`. That is why `markHandled` is an upsert and not an insert.
- **A TTL index ignores a document without the field.** A pending message has no `dispatchedAt`, so `outbox_dispatched_ttl` never removes it. No test runs the TTL monitor: re-run the probe of Decision 10 of `.workflow/specs/2026-12-01-transactional-outbox.md` (`ttlMonitorSleepSecs` 1, a 2 s TTL, documents whose `dispatchedAt` is absent, `null`, a string or a number must survive 12 s, a date an hour old must be removed).
- **The largest TTL `expireAfterSeconds` the server takes is 2_147_483_647** (a 32-bit integer), and it caps `retentionSeconds`: the schema functions throw a `RangeError` above it, where the server would reject the index at the sync. Re-check the bound against the server's.

## Changing the package

- **The `$jsonSchema` validators refuse any other field**, at every object level: a new field of the document goes into the validator and into the store in one change, and a deployed validator is replaced by the next `syncSchema`, so the instances still on the old code write the old shape against the new one.
- **An index is never changed by `syncSchema`** (`packages/database-mongo/CLAUDE.md`): a change to an index's key or options, a TTL included, is a schema migration by hand.
- **`claim` is one `findOneAndUpdate`**, the filter and the lease together: two relays never hold one message. `markDispatched` and `reschedule` filter on the lease's token, so a relay whose lease expired changes nothing.
- **The package logs nothing**: the relay does (ADR 0014).

## Tests

The suite runs against the in-memory replica set (`mongoReplicaSet()` of `@enardo/vitest-config`), one database per test, with no mock of `mongodb`: what the server does with the validator, the indexes and the transactions is the behavior under test.
