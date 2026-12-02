# Backlog

Work that is queued or proposed but not started. Each item becomes a branch.

- **Adding items.** An item enters *To evaluate* when the user approves it at a checkpoint, from a review or an analysis. It moves to *Queued* when the user puts it in the queue.
- **Removing items.** A branch removes its own item, in a commit of its own before the merge, so the item leaves this file with the merge: its spec and the git history keep the record. A dropped item moves to *Dropped*, in a line or two.
- **Format.** Every item takes a few lines, and says what, why, and where it comes from; the probes of its work go in its branch's spec. It names its source in full, never as "the same review": the item that named the review may leave the file first. Items refer to each other by branch name, not by number: numbers change as the queue moves.

## Queued

In the order approved.

- **`fix/transaction-manager-mongo/nested-run-in-transaction`: a nested transaction may hang 120 s.** Tier L: the behavior may change.
  - From reading `withTransaction` (driver 7.6.0), not run: an inner `runInTransaction` that writes a document the outer one wrote gets a `WriteConflict`, labelled `TransientTransactionError`; the driver retries it until 120 s while the outer one awaits it, then fails.
  - First step: a probe on a replica set. If it holds, decide whether the adapter refuses a nested call (with a native error: a misuse), joins the outer transaction, or only documents it.
  - From the architecture analysis of the two packages (2026-11-13).

## To evaluate

- **pnpm 12** (12.15.0 on 2026-10-23), deferred while 11 gets fixes: nothing here needs it yet. Tier L. Found in a throwaway clone:
  - it ignores `npm_config_store_dir`, so the store moves into `node_modules/` and the first install downloads everything again: `pnpm_config_store_dir`, which 11 reads too, goes in `docker/docker-compose.yml` and `docker/README.md`, with the dev container recreated;
  - the lockfile gains a leading `packageManagerDependencies` document (+158 lines), and `audit --json` counts its entries;
  - every fresh container downloads a 58 MB native binary, and each install runs a supply-chain check over the network (about 5 s);
  - `verify:all` and `pack` manifests match 11; turbo's key does not hold the pnpm version, so the checks run with `--force`.
  - From the intake of `chore/repo/upgrade-pnpm-11-28` and its `critic` run (2026-10-23).
- **No test runs a browser's own `fetch`.**
  - Every test of `@enardo/http-client` that runs in a browser stubs `fetchImpl`. What only a real `fetch` does in a browser stays untested there: CORS, a stream body and `duplex`, redirects, its rejections. Node's `fetch` is tested against local servers.
  - A page would need a server it can reach: Vitest's own, or one in the dev container exposed through Playwright's `exposeNetwork`.
  - From the spec of `chore/repo/browser-tests` (2026-10-07).
- **`EPROXY` of `@enardo/email-nodemailer` comes out `retryable: false`, for an outage too.**
  - nodemailer 10.1.0 gives `EPROXY` for an outage (a proxy that closes before the tunnel, a `502`, `503` or `504`) and for misconfigurations (a `407` or `403`, an invalid destination, a missing socks module, an unknown proxy protocol), and for a broken proxy (response headers over 64 KiB). The status is only in nodemailer's `message`, which is no stable contract and which `cause` does not carry.
  - Not `EPROXY` in `CONNECTION_FAILURES` as a whole: a `socks` proxy (its module cannot be set on the sender's transporter) and an unknown protocol fail every send, and would be retried on each message.
  - First step: the constructor refuses a `proxy` that is not `http:` or `https:`, with a `TypeError`. Then decide whether the `EPROXY` left (a `503` beside a `407`) is retryable, as a wrong host already is since a caller bounds its retries. Tier L, a new major: documented behavior changes.
  - To take up when a project configures a proxy: `cambusa`, the only consumer, does not (2026-11-09).
  - From the second review of `feature/email/send-errors` (2026-10-20), and the analyses of this item on nodemailer 10.1.0 and 10.4.0 (2026-11-09) and on 10.1.0's source (2026-11-12), source read, not run.
- **`pnpm verify` never builds the leaf packages.** The user judges it serious.
  - `verify` and `verify:all` build only the packages others depend on, for their `dist/`: the 9 leaves (`cqrs`, `database-mongo`, `email-nodemailer`, `env`, `http-client`, `id-generator-mongo`, `logger`, `password-hasher`, `uow-repository-mongo`) are never built, so a leaf whose tsdown build breaks stays green, and its `exports` paths are never checked.
  - Found after tsdown 0.23.7, which changes the `dist/` content: a full `turbo run build --force` was the only proof that the leaves still build.
  - From chunk 3 of `chore/repo/upgrade-typescript-6` and its final review (2026-11-13).
- **The Mongo suites cannot run on mongod 9.x.** 9.0 is GA (9.0.8 on 2026-11-26), and MongoDB 8 already changed how `createIndexes` judges `hidden`: a server major can break the adapters while the suites stay green on the catalog's default mongod.
  - `mongodb-memory-server` 10.4.3 hard-codes `electionTimeoutMillis: 500`, which 9.0 refuses (93 `InvalidReplicaSetConfig`, under the 2000 ms heartbeat): no replica set starts. 11.4.0 sets 5000 and starts 9.0.8; its default mongod is 8.2.6.
  - To decide: which mongod versions the suites run on (the catalog's default only, or also the newest major through `MONGOMS_VERSION`, uncached since turbo's key does not hold it).
  - From the probes of `fix/database-mongo/keep-hidden-on-mongo-8` (2026-11-26).
- **TypeScript 7** (7.0.2 on 2026-11-13), waiting for typescript-eslint's support (typescript-eslint#10940, for TS ≥ 7.1).
  - With TS 7, typescript-eslint 8.72.2 refuses to load ("does not support TS 7.0") and the JS compiler API is gone; tsdown ≥ 0.23 accepts ^7.
  - The one working layout today aliases `typescript` to `@typescript/typescript6` beside TS 7 for `tsc`, which every project using `@enardo/eslint-config` would have to copy: rejected.
  - From the probes of `chore/repo/upgrade-typescript-6` (2026-11-13); its spec holds them.
- **No script checks the packages' markdown format.** Every package's `format:check` covers only `src` and `__tests__`, so a README or a `CLAUDE.md` that Prettier would change stays green: `packages/uow-repository-mongo/README.md` already fails `prettier --check` on main.
  - From chunk 8 and the final review of `feature/outbox/transactional-outbox` (2026-12-02).
- **The logger's tests bracket winston's timestamp between two clock reads.** `packages/logger/__tests__/winston/console-logger.test.ts:68-80` (`expectBetween`, with `Date.now()` before and after) can fail when the dev container's clock steps back, as the outbox's `handledAt` test did; the root `CLAUDE.md`, *Testing*, now refuses the pattern.
  - From the lesson critic of `feature/outbox/transactional-outbox` (2026-12-02).
- **`@enardo/outbox`'s README illustrates `IdempotentEventHandler` with an email.** Its example handler sends a welcome mail, the one effect outside the transaction the wrapper does not cover; a database write in the handler's transaction would show what the wrapper guarantees.
  - From the final review of `feature/outbox/transactional-outbox` (2026-12-02).
- **`OutboxRelay.stop()`'s JSDoc leaves out a second call while stopping.** The spec has it resolve with the pending `stop()`, and the code does; the JSDoc does not say so.
  - From the final review of `feature/outbox/transactional-outbox` (2026-12-02).

- **How the packages keep a changelog.** None has one today: a version is its `package.json` field, published through the `publish` skill, and what changed is only in the commits. Decide whether to keep one (a `CHANGELOG.md` per package, changesets, or none) and the rule that goes with it.
  - The user's choice, deferred at the spec of `feature/email/in-memory-test-sender` (2026-12-02).
- **Nothing in `verify` checks that a package's `exports` point at files its build writes.** Tests import `~/…`, which is `src/`: a wrong path in `exports`, or a `build` that names its output differently (tsdown's unnamed entries write `dist/testing/index.mjs`, not `dist/testing.mjs`), passes every check and ships broken. `@enardo/email/testing` is the first subpath, and `@enardo/email` is no leaf, so this differs from the item on leaf builds.
  - From the spec review of `feature/email/in-memory-test-sender` (2026-12-02).

## Dropped

What was decided against, so that it is not proposed again. One or two lines each: the reason, and where the decision lives when it lives elsewhere. The full analysis is in the history (`git log -S '<title>' -- .workflow/backlog.md docs/backlog.md`).

- **`feature/uow-repository/commit-change-set`, change notifications of a commit** (2026-11-10). The unit of work hands over the domain events instead (ADR 0021); created/updated/deleted notifications carry no intent, duplicate the store's change streams and have no consumer.
- **`INVALID_ENTITY_ID` as a native error** (2026-11-05). It stays a `BaseError`: the id comes from a request's parameters, outside the app (ADR 0018).
- **Removing `isBaseErrorLike`** (2026-11-05). The brand is the only namespace of the unprefixed codes (ADR 0012 points 4 and 7); removing it saves little and costs a major of `@enardo/errors`.
- **`fix/errors/proto-key-in-serialize`** (2026-10-02). An own `__proto__` field is only made on purpose; untrusted input belongs in `details`, which keeps the key.
- **A sync `Iterable<Uint8Array>` body on Node** (2026-10-22). Node's `fetch` sends it as a string; `@enardo/http-client`'s README documents it, and excluding it is a major for a case no consumer has.
- **Splitting `@enardo/logger`** (2026-10-22). The app picks a transport, not winston, so one opaque package (root `CLAUDE.md`, *Architecture conventions*); the local `Logger` copies in `cqrs` and `http-client` are on purpose.
- **A check of the codes' uniqueness in `pnpm verify`** (2026-10-23). Set aside until a first collision (ADR 0012, *Alternatives considered*).
- **A manifest and README check in `pnpm verify`** (2026-10-26). A script to maintain for rules a review already checks.
- **An error of another realm in the logger** (2026-10-26). No code meets one, and `Error.isError` is missing from Node 22 and the presets' `ES2022` lib.
- **A path climbing above `@enardo/http-client`'s `baseUrl`** (2026-11-02). The README says so; checking it belongs to the caller's input validation, and an opt-in helper would be a minor if a project needs it.
- **`no-restricted-exports` in the presets** (2026-11-02). It would prevent one rename that review catches, and costs a major of `@enardo/eslint-config`.
- **Patching `BcryptPasswordHasher`'s 72-byte limit** (2026-11-03). Replaced by Argon2id in `@enardo/password-hasher` (ADR 0016).
- **`@typescript-eslint/naming-convention` against the `I` prefix** (2026-11-05). Review is enough once no type has it, and the rule misses re-exports (ADR 0017).
- **`serializeError` calling a nested cause's `toJSON()`** (2026-11-09). No class overrides `toJSON()`; the READMEs of `@enardo/errors` and `@enardo/logger` state the limit. To reopen at the first class that needs an override.
- **OAuth2 token endpoint outages as `retryable`** (2026-11-09). `EOAUTH2` is nearly always permanent, and the status never reaches the error; no project uses OAuth2.
- **Most failure tests of `@enardo/events` recognize `EventHandlersFailedError` by its class** (2026-11-12). Asserting `isBaseErrorLike` and `code` in each adds nothing: in a test, which shares one copy of the package, `toBeInstanceOf` with the class is reliable (ADR 0012 point 3) and the root `CLAUDE.md` lists the class among what a test asserts; the brand and code are asserted once on the class and once on the bus's rejection.
