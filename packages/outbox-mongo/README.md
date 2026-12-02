# @enardo/outbox-mongo

The MongoDB storage for [`@enardo/outbox`](../outbox/README.md): the schemas of the outbox and handled-events collections, and the two stores. The outbox store writes in the transactions of [`@enardo/transaction-manager-mongo`](../transaction-manager-mongo/README.md), and the collections are created and indexed by [`@enardo/database-mongo`](../database-mongo/README.md).

```ts
const outboxStore = new MongoOutboxStore<ProductEvent>(db);
const handledEventStore = new MongoHandledEventStore(db);
```

> Published to the `@enardo` registry. MongoDB transactions need a replica set or a sharded cluster, even a single-node replica set.

## Contents

- [What it provides](#what-it-provides)
- [Usage](#usage)
- [Retention](#retention)
- [Limits](#limits)
- [Contributing](#contributing)

## What it provides

| Export                          | Implements                            | Job                                                                                                   |
| ------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `outboxSchema(options?)`        |                                       | The outbox collection's validator and indexes, as a `MongoSchema` for `syncSchema`                    |
| `handledEventsSchema(options?)` |                                       | The same for the handled-events collection                                                            |
| `MongoOutboxStore`              | `OutboxStore<MongoTransaction, E>`    | Appends events in the caller's transaction; claims one due message with one atomic `findOneAndUpdate` |
| `MongoHandledEventStore`        | `HandledEventStore<MongoTransaction>` | Records a mark per event and handler in the caller's transaction                                      |

## Usage

**1. Install the packages** in the app. The app runs `syncSchema`, so it lists `@enardo/database-mongo` and its peers in its own `dependencies`, along with the packages it uses:

```sh
pnpm add @enardo/events @enardo/outbox @enardo/outbox-mongo @enardo/database-mongo @enardo/transaction-manager-mongo @enardo/uow-repository mongodb
```

`@enardo/database-mongo` and `@enardo/transaction-manager-mongo` have peers of their own, which their READMEs show: [database-mongo](../database-mongo/README.md), [transaction-manager-mongo](../transaction-manager-mongo/README.md).

**2. Create the collections** once, before the rollout, with the schemas. Give the schema and the store the same collection name: nothing checks that they match, so keep it in one constant.

```ts
import { MongoDatabase } from "@enardo/database-mongo";
import { handledEventsSchema, outboxSchema } from "@enardo/outbox-mongo";

const OUTBOX = "outbox";
const HANDLED_EVENTS = "handledEvents";

const database = new MongoDatabase({ dbUri, dbName: "app" });
await database.connect();
await database.syncSchema([
  outboxSchema({ collectionName: OUTBOX }),
  handledEventsSchema({ collectionName: HANDLED_EVENTS }),
]);
```

The defaults are `"outbox"` and `"handledEvents"`.

**3. Write the events with the aggregate** and run the relay:

```ts
import {
  TrackingRepository,
  TransactionalUnitOfWork,
} from "@enardo/uow-repository";
import { OutboxRelay, RelayWakingUnitOfWork } from "@enardo/outbox";
import { MongoOutboxStore } from "@enardo/outbox-mongo";

const db = database.getDb();
const outboxStore = new MongoOutboxStore<ProductEvent>(db, {
  collectionName: OUTBOX,
});

const relay = new OutboxRelay<ProductEvent>({ store: outboxStore, bus });

// Created for each use case: a unit of work can be used once.
export function createProductContext() {
  const products = new TrackingRepository(productStore, productMapper, {
    pullEvents: (product) => product.pullEvents(),
  });
  const unitOfWork = new TransactionalUnitOfWork<
    MongoTransaction,
    ProductEvent
  >(transactionManager, {
    onEvents: (events, transaction) => outboxStore.append(events, transaction),
  });
  unitOfWork.register(products);
  return { products, unitOfWork: new RelayWakingUnitOfWork(unitOfWork, relay) };
}

relay.start();
// ... on shutdown, before closing the connection:
await relay.stop();
```

The stores and the relay are created once; the unit of work, its repositories and the `RelayWakingUnitOfWork` are created for each use case.

`stop()` matters: the sweep's timer keeps a Node process alive. The relay, the options of its backoff and the idempotent handler are described in [the outbox's README](../outbox/README.md).

**4. Make a handler idempotent** with the handled-events store and the Mongo transaction manager. The mark and the handler's writes commit together:

```ts
import { IdempotentEventHandler } from "@enardo/outbox";
import { MongoHandledEventStore } from "@enardo/outbox-mongo";

const handledEventStore = new MongoHandledEventStore(db, {
  collectionName: HANDLED_EVENTS,
});

bus.subscribe(
  "product.created",
  new IdempotentEventHandler(projectProduct, {
    name: "project-product",
    transactionManager,
    store: handledEventStore,
  }),
);
```

## Retention

A dispatched message and a mark are removed by a TTL index, `retentionSeconds` after `dispatchedAt` and `handledAt`. A pending message has no `dispatchedAt`, so it is never removed.

- `retentionSeconds` is an integer from 1 to 2_147_483_647 seconds, the largest `expireAfterSeconds` the server takes. Default 2_592_000 (30 days). Anything else throws a `RangeError` before any sync.
- **Keep the marks as long as a delivery can repeat.** A mark that expired before a late delivery lets a handler run twice: set the marks' retention above the longest time a message can wait, its retries included. There is no cap on attempts, so a message that keeps failing is delivered again for as long as it is pending.
- **Changing it is a manual step.** `syncSchema` never changes an existing index. With a new `retentionSeconds` on a database that has the TTL index, it rejects with an `Error` whose `cause` is the server's `IndexOptionsConflict` (code 85), and leaves the index as it was. Drop the TTL index by hand (`outbox_dispatched_ttl` or `handled_events_ttl`), then run `syncSchema` again. The TTL monitor removes documents about once a minute, not at the second.

## Limits

- **The outbox event is four fields:** `eventId`, `eventName`, `payload` and `occurredAt`. Any other field of the event type is not stored, and a delivery gets it back absent.
- **The payload is plain data.** It goes through BSON: a class instance comes back a plain object, a `Map` or a `bigint` comes back changed, an `undefined` in an array comes back `null`. An `undefined` payload, or an `undefined` field of one, is not stored and reads back absent.
- **No order between events**, and at least once: a handler that needs an order checks it itself, and handlers are idempotent.
- **The clocks must agree.** The relay times the leases by its own clock and a message is due from its event's `occurredAt`: the clocks of the relays, and of the instances that raise events, must agree to well within the lease's duration.
- **A duplicate `eventId`** rejects with the driver's duplicate-key error, which aborts the transaction.
- **A replica set is required**, as for every Mongo transaction.

## Contributing

### Setup

```sh
pnpm install
pnpm exec turbo run build --filter=@enardo/outbox-mongo^...   # the tests import the other packages from their dist/
cd packages/outbox-mongo
pnpm test
```

The tests run against an in-memory replica set. The facts of the driver and of mongod that the stores rely on are in [CLAUDE.md](CLAUDE.md).
