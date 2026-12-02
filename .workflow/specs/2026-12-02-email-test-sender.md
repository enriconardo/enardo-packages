---
status: approved
branch: feature/email/in-memory-test-sender
inputs: none
depends_on: packages/email/src/index.ts, packages/email/src/email-sender.ts, packages/email/src/email.types.ts, packages/email/src/errors/index.ts, packages/email/src/errors/email-send-failed.error.ts, packages/email/src/errors/email-recipients-refused.error.ts, packages/email/src/errors/invalid-email-message.error.ts, packages/email/__tests__/errors.test.ts, packages/email/package.json, packages/email/README.md, packages/email/tsconfig.json, packages/email/vitest.config.ts, packages/email-nodemailer/CLAUDE.md, packages/email-nodemailer/src/nodemailer-email-sender.ts, packages/typescript-config/library.json, CLAUDE.md
---

# `@enardo/email/testing`: a sender that records messages instead of sending them

## Why

`@enardo/email` defines the send port (`EmailSender`) and its errors. `@enardo/email-nodemailer` is its only implementation in this repo (`git grep`), and the projects that send email live in repos of their own.

A consumer that tests code which sends email has two options today. It can write its own fake of `EmailSender`, or it can run the real adapter against a relay. No package ships a double: the explorer's map shows that fakes live only in each package's `__tests__/support/`.

The human asked for the double, for the tests of the kit's consumers. No consumer's fake was examined here. The cost the double avoids is each consumer rewriting one, and that fake drifting from the port's contract: validation, `InvalidEmailMessageError`, and the errors a retry has to handle.

## What

A new subpath export, `@enardo/email/testing`, whose only runtime export is `RecordingEmailSender`. The package's main entry (`@enardo/email`) does not change: it does not export the double. The subpath depends on nothing but what `@enardo/email` already depends on (`@enardo/errors`): no nodemailer, no test runner.

The class lives in `src/testing/recording-email-sender.ts`, re-exported by `src/testing/index.ts`. Files under `src/testing/` import the package's own code through `~/…` (`~/errors`, `~/email.types`, `~/email-sender`), never through `@enardo/email`. A self-import would resolve through `exports` to `dist/`, and would load a second copy of the error classes.

### `RecordingEmailSender implements EmailSender`

```ts
import type { EmailMessage, EmailRecipient, SendEmailOptions } from "~/email.types";
import type { EmailSender } from "~/email-sender";
import type { EmailRecipientsRefusedError, EmailSendFailedError } from "~/errors";

/** A send that the sender recorded: a frozen copy of what the caller passed. */
export interface SentEmail {
  readonly message: Readonly<EmailMessage>;
  /** `options.tags`, copied, or `undefined` when the call passed none. */
  readonly tags: Readonly<Record<string, string>> | undefined;
}

/** What a configured failure rejects `send` with. */
export type SendFailure = EmailSendFailedError | EmailRecipientsRefusedError;

export interface RecordingEmailSenderOptions {
  /** The sender of a message without `from`; with none, such a message is a misuse. */
  defaultFrom?: EmailRecipient;
}

export class RecordingEmailSender implements EmailSender {
  constructor(options?: RecordingEmailSenderOptions);
  send(message: EmailMessage, options?: SendEmailOptions): Promise<void>;

  /** Every recorded send, oldest first: a new frozen array on each call. */
  sent(): readonly SentEmail[];
  /** The latest recorded send, or `undefined`. */
  last(): SentEmail | undefined;
  /** The recorded sends whose `to` holds `address`, compared case-insensitively, oldest first. */
  sentTo(address: string): readonly SentEmail[];
  /** The number of calls to `send` since creation or the last `clear()`, whatever their outcome. */
  get attempts(): number;
  /** Empties the recorded sends and sets `attempts` to 0. The failure configuration stays. */
  clear(): void;

  /** Every later `send` rejects with `error`, until `succeed()`. */
  failWith(error: SendFailure): void;
  /** The next `times` sends (default 1) reject with `error`, then the sender goes back to what it did before. */
  failNext(error: SendFailure, times?: number): void;
  /** Removes `failWith` and every queued `failNext`: sends succeed again. */
  succeed(): void;
}
```

The behavior of `send`, in order:

1. `attempts` grows by one on every call. This includes a call that validation rejects.
2. **Validation, as the port's contract says**, before anything else. A rejection here records nothing and leaves the failure configuration as it is: it never uses up a `failNext`.
   - **Each value is read once.** That covers `to`, each of its entries, each recipient's `address` and `name`, and `subject`, `text`, `html`, `from`, `replyTo` and `options.tags`, as `email-nodemailer` does. The record is built from the values that were checked, so a getter that answers differently on a second read changes nothing. A getter that throws rejects `send` with what it threw: the contract allows "what a value of the caller's threw when read".
   - An empty `to` list rejects with `InvalidEmailMessageError` `{ field: "to", reason: "empty" }`.
   - Some recipients are refused: an entry of `to` that is not a non-null object (`null`, a string), or whose `address` is not a string that is non-empty once trimmed. The refusal is `InvalidEmailMessageError` `{ field: "to", reason: "address", index }`, where `index` is 0 for a single recipient. `from` and `replyTo` count as present when they are not `undefined`. When present, they get the same check, which rejects with `{ field: "from" | "replyTo", reason: "address" }`, `null` included. The double checks nothing else in an address: the caller validates it, as the contract says.
   - A `subject` or `text` that is not a string rejects with a `TypeError` with no `code`, and so does an `html` that is neither `undefined` nor a string. The error's message names the field, and holds none of the message's content.
   - No `from` and no `defaultFrom` rejects with an `Error` with no `code`.
   - The constructor checks `defaultFrom` the same way, and throws a `TypeError` when its address is refused.
3. **The configured failure.** A queued `failNext` goes first: the oldest one, which uses up one of its `times`. Without one, a `failWith` applies. `send` rejects with that error instance as given. A failed send is not recorded.
   - An `EmailRecipientsRefusedError` may name, in `details.refused`, an `index` that `to` does not hold. `send` then rejects with a `RangeError` instead: the test is misconfigured, since the port never names a recipient that `to` does not hold. A `failNext` is used up all the same.
4. **Otherwise** the send is recorded, and `send` resolves. The record is a deeply frozen copy of the message's fields, each present only when it was not `undefined`:
   - `to`, in its form, single or a list;
   - `subject`, `text` and `html`;
   - `from` and `replyTo`.

   Each recipient's copy holds `address` and, when it was not `undefined`, `name`, both as given (not trimmed). `tags` is a frozen copy of `options.tags`. The record keeps `from` as the caller gave it: it does not fill in `defaultFrom`.
5. `send` never modifies `message` or `options`. It records `tags`, which is what the contract says a provider does with them.

The other members:

- `failNext(error, times)` with a `times` that is not a positive integer throws a `RangeError`.
- Several `failNext` calls queue up, in order.
- `failWith` replaces an earlier `failWith`.
- `sentTo` lowercases `address` and the recorded addresses of `to`, then compares them exactly, with no trimming. It never looks at `from` or `replyTo`.
- `sent()`, `last()` and `sentTo()` return the frozen records themselves. The arrays that `sent()` and `sentTo()` return are new on each call, and frozen.

Out of scope:
- A partial delivery for an `EmailRecipientsRefusedError`, which would record the recipients that were not refused.
- A configured `InvalidEmailMessageError` (see *Decisions*).
- Delays and timeouts.
- Fake versions of other ports.
- A changelog: the human's decision, below.
- A check that the subpath runs without Node. The package's `tsconfig` and ESLint presets are Node's, as for the rest of `@enardo/email`. The double uses no Node API, but nothing enforces that.

### Package

- `package.json`:
  - an `exports["./testing"]` entry: `{ "types": "./dist/testing.d.mts", "import": "./dist/testing.mjs" }`;
  - `build` becomes `tsdown --entry.index src/index.ts --entry.testing src/testing/index.ts --format esm --dts`, and `dev` the same with `--watch` (see *Probe*);
  - `version` goes to `1.1.0`, a minor version for new API;
  - `description` mentions the test sender: "Email sender contract: the message types, the errors of send, and a recording sender for tests."
- The root `CLAUDE.md` line "One entry point, `src/index.ts` → `dist/index.mjs` + `.d.mts`; the config packages ship their files as they are" loses its rule but keeps its description. It becomes: "The main entry is `src/index.ts` → `dist/index.mjs` + `.d.mts`; the config packages ship their files as they are."

## Decisions

- **A subpath, not a package of its own nor an export of the main entry**: the human's decision ("scelgo a"). The other options were:
  - a package such as `@enardo/email-memory`, which adds a package for one class;
  - an export of `"."`, which would put the double in every production import;
  - doing nothing, so that each consumer keeps a fake in its `__tests__/support/`, as this repo does. That fake drifts from the contract.

  Code splitting keeps the error classes in one chunk that both entries import. This keeps `instanceof` true between an error that the double throws and the class that the main entry exports (see *Probe*).
- **No ADR, and the root `CLAUDE.md` drops the one-entry-point rule**: the human's decision. In their words: "non serve ADR, anzi, puoi eliminare la regola dal `CLAUDE.md`. Non vedo perché dovrebbe essere una regola". The rule is not replaced by a rule on subpaths. The line's description of the layout stays, as the main entry's: the human asked to remove the rule, not the description.
- **No changelog; the version goes to 1.1.0**: the human's decision. In their words: "come gestire i changelog lo decideremo più avanti". The kit has no changelog: versions live in `package.json` and are published through the `publish` skill. How to keep a changelog is a backlog candidate.
- **The failure API is `failWith` / `failNext(error, times)` / `succeed()`, taking an error instance that the test builds**: agreed with the human. `failNext` covers the retry test of "fails twice, then succeeds". The alternative was a per-message function `(message) => error | undefined`. It was not asked for, and the queue covers retries.
- **A failure is a `SendFailure` only, not an `InvalidEmailMessageError`.** The port raises the latter from the message itself, before sending, and the double raises it from its own validation. A caller that handles the refusal of an address only an implementation refuses reaches it with an empty or blank address. The README says so.
- **A failed send is not recorded, and `attempts` counts every call**: agreed with the human. "Recorded" means "accepted by the relay". That is also true for an `EmailRecipientsRefusedError`, although a real relay would have taken the message for the recipients that were not refused. Recording that partial delivery was left out of scope.
- **The double validates as the port's contract says, reads each value once, and records frozen copies**: agreed with the human. A fake that accepts what the real adapter refuses lets a caller's bug pass its tests. The double does not copy `email-nodemailer`'s stricter address rule (a dot-atom of ASCII): that is the adapter's own rule, not the contract's, and a README names only the packages its package depends on. Reading once is `email-nodemailer`'s rule too (`packages/email-nodemailer/CLAUDE.md`).
- **`sentTo` is case-insensitive, on `to` only**: agreed with the human. A domain is case-insensitive, and real relays treat the local part as case-insensitive too.
- **Validation runs before the configured failure, and does not use up a `failNext`**: the contract says `InvalidEmailMessageError` and the native errors come "before anything is sent". A retry test that sends a valid message then sees exactly the failures it queued.
- **The record keeps `from` as given.** The alternative was filling in `defaultFrom`. Keeping it lets `expect(sender.last()?.message).toEqual(message)` hold for a message without `from`, and the test already knows `defaultFrom`.
- **`clear()` keeps the failure configuration.** A test sets up its failure after the shared `clear()` of a `beforeEach`. `succeed()` removes the failure on its own.
- **Nothing in `verify` checks the `./testing` export or the names of the built files.** The tests import `~/testing`, which is `src/`. The probe checked the build's output names and `instanceof` through `exports` once. The chunk that writes `package.json` repeats that check: it builds, then imports both subpaths from a Node script outside the package, through `exports`. Before a publish, the `publish` skill's inspection of the tarball lists `dist/testing.mjs` and `dist/testing.d.mts`. Checking a package's `exports` in `verify` is a backlog candidate.

## Probe

The probe ran on a throwaway copy of the package, built with the repo's tsdown 0.23.7 (rolldown 1.3.2), typescript 6.0.3 and Node 24.

- **Output names.**
  - `tsdown --entry.index src/index.ts --entry.testing src/testing/index.ts --format esm --dts` writes `dist/index.mjs`, `dist/testing.mjs`, `dist/index.d.mts` and `dist/testing.d.mts`, plus hashed shared chunks. No config file is needed.
  - Both entries must be named. The unnamed form `tsdown src/index.ts src/testing/index.ts` writes `dist/testing/index.mjs` instead.
- **One copy of the classes.**
  - The error classes are emitted once, in a shared chunk that both `.mjs` entries import.
  - A Node consumer imported `@enardo/email` and `@enardo/email/testing` through `exports`. An error that the testing entry threw was `instanceof` the class from the main entry.
- **One copy of the types.** `testing.d.mts` imports the types from the same shared declaration chunk as `index.d.mts`. `tsc` in a consumer resolved `@enardo/email/testing` with `exports["./testing"] = { "types": "./dist/testing.d.mts", "import": "./dist/testing.mjs" }`, under both `moduleResolution: bundler` and `nodenext`.
- **Watch mode.** The same form with `--watch` builds both entries and rebuilds on changes.

## Test cases

In `packages/email/__tests__/testing/recording-email-sender.test.ts`, importing from `~/testing` (and the error classes from `~/index`). The cases on the entry point go in `__tests__/testing/index.test.ts`.

1. A send resolves and records one `SentEmail` whose `message` has `to` (`{ address, name }`), `subject`, `text` and `html` equal to those given, and `tags` `undefined`.
2. A send with `options.tags` records an equal copy of the tags.
3. Three sends: `sent()` lists them in order, and `last()` is the third.
4. `last()` on a new sender is `undefined`, and `sent()` is `[]`.
5. `sentTo("B@Example.com")` returns, in order, the sends whose `to` (single or list) holds `b@example.com`. It does not return a send where that address is only `from` or `replyTo`.
6. The record is deeply frozen:
   - `Object.isFrozen` holds for the record, its `message`, `to` (and each recipient), `from`, `replyTo` and `tags`;
   - the arrays that `sent()` and `sentTo()` return are frozen;
   - two calls to `sent()` return different arrays.
7. Mutating the caller's message, its `to` array, a recipient or its tags after the send leaves the record unchanged. `send` leaves the caller's objects not frozen and unchanged.
8. `clear()` empties `sent()` and sets `attempts` to 0. A later send is recorded as the first.
9. `clear()` keeps a `failWith`: the next send rejects with it.
10. `failWith(e)`: two sends both reject with the same `e` (`toBe`). Nothing is recorded, and `attempts` is 2.
11. `succeed()` after `failWith`: the next send resolves and is recorded.
12. `failNext(e, 2)`: the first two sends reject with `e`, the third resolves and is recorded. `attempts` is 3.
13. `failNext(e1)`, then `failNext(e2)`: the first send rejects with `e1`, the second with `e2`, the third resolves.
14. `failNext(e1)` with `failWith(e2)` set: the first send rejects with `e1`, the next ones with `e2`.
15. `succeed()` drops the queued `failNext`s.
16. `failNext(e, 0)`, `failNext(e, -1)`, and `failNext(e, 1.5)` each throw a `RangeError`.
17. `failWith(new EmailRecipientsRefusedError([{ index: 1, retryable: true }]))` with a two-recipient `to` rejects with that error, whose `code` is `EMAIL_RECIPIENTS_REFUSED` and whose `details.refused` is `[{ index: 1, retryable: true }]`. The same error with a single recipient rejects with a `RangeError`.
18. `failNext` with that error, and a single recipient, rejects with a `RangeError`. The next send resolves: the `failNext` was used up.
19. An empty `to` rejects with an `InvalidEmailMessageError` (`toBeInstanceOf` the class from `~/index`), with `code` `INVALID_EMAIL_MESSAGE` and `details` `{ field: "to", reason: "empty" }`.
    - It does so even with `failWith` set.
    - It leaves a queued `failNext` in place: the next valid send rejects with that `failNext`.
    - Nothing is recorded, and `attempts` counts the call.
20. A refused recipient rejects with an `InvalidEmailMessageError` (`toBeInstanceOf`, `code`, `details`):
    - `{ address: "" }` as the single `to` gives `{ field: "to", reason: "address", index: 0 }`;
    - `"  "` at `to[1]` gives `index: 1`;
    - `null` or a string at `to[0]` of a list gives `index: 0`;
    - a refused `from` gives `{ field: "from", reason: "address" }`, `from: null` included;
    - a refused `replyTo` gives `{ field: "replyTo", reason: "address" }`.
21. A `subject`, `text` or `html` (`null`, a number) that is not a string rejects with a `TypeError` with no `code`. Its message does not contain the message's other content (a distinctive `text` with a bad `subject`). A message without `html` is accepted.
22. A message without `from`, on a sender without `defaultFrom`, rejects with an `Error` with no `code`. On a sender with `defaultFrom`, it is recorded without `from`.
23. `new RecordingEmailSender({ defaultFrom: { address: "" } })` throws a `TypeError`.
24. A getter on `to` that throws rejects `send` with what it threw, and nothing is recorded.
25. A `subject` getter that returns a string on its first read and a number after: the send resolves, the getter was read once, and the record holds the first string.
26. The `./testing` entry exports exactly `RecordingEmailSender` at run time. The main entry's runtime exports stay the three errors (the existing test, unchanged).
27. Type level: `RecordingEmailSender` is assignable to `EmailSender`, and `failWith` refuses an `InvalidEmailMessageError` (`@ts-expect-error`).

## Docs

- `packages/email/README.md`:
  - The *Exports* table gains a line for the `@enardo/email/testing` subpath.
  - A new *Testing* section covers `@enardo/email/testing`:
    - the API and an example of a retry test;
    - the validation and failure rules;
    - why a configured failure cannot be an `InvalidEmailMessageError`.
  - *Contributing* gains a line saying the double is tested with the package.
- `packages/email/package.json`: the `description`.
- Root `CLAUDE.md`: the one-entry-point line, as *Package* says.

## Chunks

- [x] 1. Recording sender: record, read back, freeze, clear, and the `./testing` entry (test-first): packages/email/src/testing/recording-email-sender.ts, packages/email/src/testing/index.ts, packages/email/__tests__/testing/recording-email-sender.test.ts, packages/email/__tests__/testing/index.test.ts; cases: 1, 2, 3, 4, 5, 6, 7, 8, 26
- [x] 2. Configured failures: `failWith`, `failNext`, `succeed`, the refused-recipient `RangeError` (test-first): packages/email/src/testing/recording-email-sender.ts, packages/email/__tests__/testing/recording-email-sender.test.ts; cases: 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 27
- [ ] 3. Validation as the port's contract says, read-once values, `defaultFrom` check (test-first): packages/email/src/testing/recording-email-sender.ts, packages/email/__tests__/testing/recording-email-sender.test.ts; cases: 19, 20, 21, 22, 23, 24, 25
- [ ] 4. Package wiring and docs: `./testing` export, build/dev entries, version 1.1.0, description, README, root CLAUDE.md (no test-first): packages/email/package.json, packages/email/README.md, CLAUDE.md; cases: none. The build and `exports` check of *Decisions* runs here: build, then import both subpaths from a Node script outside the package.
