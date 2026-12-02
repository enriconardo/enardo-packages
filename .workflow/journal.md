# Task journal

branch: feature/outbox/transactional-outbox
tier: L
command: build
phase: close/write
base: 5077e0c
started: 2026-12-01T15:59:45Z
verify_red_streak: 0
spec: .workflow/specs/2026-12-01-transactional-outbox.md
approved: 5077e0c

## Intent

Build the approved spec .workflow/specs/2026-12-01-transactional-outbox.md: its *Why*, *What* and *Decisions* hold the intent.

## Open findings

- [resolved: chunk 9, Decision 21] flaky test, committed in chunk 6 (reported by chunk 7's test-author): packages/outbox-mongo/__tests__/mongo-handled-event-store.test.ts:55 brackets `handledAt` between two `new Date()` reads; the container's clock sometimes steps back ~3 s (host resync), and it failed once in 60 package runs (`expected 1796196580633 to be less than or equal to 1796196577437`). For the human at the checkpoint: fix in this branch (a test-only commit) or a backlog item.

- [resolved: spec correction, Decision 20, cap in retention.ts] chunk 5 (step review round 1): `retentionSeconds` above 2_147_483_647 passes the schema functions and fails only at `syncSchema` (server: TTL must fit 32 bits), leaving the collection without its indexes. The spec says "a positive integer", silent on the upper limit: the human decides whether to cap it (a spec correction).

- [resolved in chunk 4: #warn/#debug wrappers, logger-throws and second-stop tests] for chunk 4 (step review chunk 3 round 2, unconfirmed): a logger whose `warn` throws may make `#runRounds` reject before `#round = undefined`, leaving the relay unable to run another round even after stop()/start(); chunk 4's failure handling must not leave `#round` set. Also chunk 4's case: a second `stop()` while the first is pending resolves when the first does (no test yet).

## Lesson candidates

- a test that brackets a time written by the store's clock between two `new Date()` reads (chunk 6) passed its step review and flaked later: the dev container's clock steps back ~3 s on a host resync.

## Backlog candidates

- (lesson-critic) packages/logger/__tests__/winston/console-logger.test.ts:68-80 brackets a winston timestamp between two `Date.now()` reads: the same latent flake.

- (code-reviewer) packages/outbox/README.md: the IdempotentEventHandler example uses `sendWelcomeMail`, an effect outside the transaction the wrapper does not cover; a database write would illustrate it better.
- (code-reviewer) packages/outbox/src/outbox-relay.ts `stop()` JSDoc: add "while stopping, resolves with the pending `stop()`".
- [moot: fixed in chunk 9] (code-reviewer) the flaky `handledAt` bracket in packages/outbox-mongo/__tests__/mongo-handled-event-store.test.ts:38-55 (see Open findings): check a Date close to now with a few seconds' margin.

- no script checks the format of the packages' markdown (`format:check` covers only `src` and `__tests__`); packages/uow-repository-mongo/README.md already fails `prettier --check` on main (found in chunk 8).

## Log

- 2026-12-01T15:59:45Z opened on 5077e0c of main
- 2026-12-01T16:01:22Z chunk 1: lint/format scripts of packages/outbox cover src only (no __tests__ yet); chunk 2 adds __tests__ to lint, lint:fix, format, format:check with the test script
- 2026-12-01T16:02:29Z chunk-1-review-232ed2322f0c: .git/overload/kept/feature/outbox/transactional-outbox/chunk-1-review-232ed2322f0c.md
- 2026-12-01T16:02:29Z step review chunk 1 round 1 on 232ed2322f0cb72c14eb05b6ee019f894b5e18bf: 0 findings
- 2026-12-01T16:08:54Z chunk-2-review-4dd9045a964d: .git/overload/kept/feature/outbox/transactional-outbox/chunk-2-review-4dd9045a964d.md
- 2026-12-01T16:08:54Z step review chunk 2 round 1 on 4dd9045a964d8d8c21024158cfc9e90ba4ac1095: 0 findings
- 2026-12-01T16:22:42Z chunk-3-review-df01e43d41be: .git/overload/kept/feature/outbox/transactional-outbox/chunk-3-review-df01e43d41be.md
- 2026-12-01T16:22:42Z step review chunk 3 round 1 on df01e43d41be0dfb430ed08274d9a26bee07ecd1: 3 findings (2 code, 1 test), all accepted; lost-wake fix also gets a test after the code; start() misuse test stays chunk 4's
- 2026-12-01T16:30:02Z chunk-3-review-03dc98d0d2c0: .git/overload/kept/feature/outbox/transactional-outbox/chunk-3-review-03dc98d0d2c0.md
- 2026-12-01T16:30:02Z step review chunk 3 round 2 on 03dc98d0d2c07cf207ffcbcdc0a3a024a433cee9: 0 findings
- 2026-12-01T16:42:37Z chunk-4-review-5b5115870905: .git/overload/kept/feature/outbox/transactional-outbox/chunk-4-review-5b5115870905.md
- 2026-12-01T16:42:37Z step review chunk 4 round 1 on 5b5115870905eac45c668c717cb31a9e5a93662f: 1 finding (test), accepted
- 2026-12-01T17:29:18Z chunk-4-review-6c6540208430: .git/overload/kept/feature/outbox/transactional-outbox/chunk-4-review-6c6540208430.md
- 2026-12-01T17:29:18Z step review chunk 4 round 2 on 6c654020843058803506eb975cb0c14b54413f60: 1 finding (test), accepted
- 2026-12-01T17:31:51Z chunk-4-review-054177f72992: .git/overload/kept/feature/outbox/transactional-outbox/chunk-4-review-054177f72992.md
- 2026-12-01T17:31:51Z step review chunk 4 round 3 on 054177f7299282cb6a9c4a9d6232954bf05673f1: 0 findings
- 2026-12-01T17:41:29Z chunk-5-review-ddbffca4ec5e: .git/overload/kept/feature/outbox/transactional-outbox/chunk-5-review-ddbffca4ec5e.md
- 2026-12-01T17:41:29Z step review chunk 5 round 1 on ddbffca4ec5e85e3eea29de731a1c3b9ffd5fcb0: 1 finding (code), spec silent on the upper limit of retentionSeconds: to the human
- 2026-12-01T17:43:32Z human: 'Sì, max 2_147_483_647' (cap retentionSeconds at 2_147_483_647, RangeError above)
- 2026-12-01T17:43:32Z spec correction: retentionSeconds capped at 2_147_483_647 (What, Test cases, Decision 20)
- 2026-12-01T17:44:09Z map: .git/overload/kept/feature/outbox/transactional-outbox/map.md
- 2026-12-01T17:45:58Z correction-review-34acbfbf9a11: .git/overload/kept/feature/outbox/transactional-outbox/correction-review-34acbfbf9a11.md
- 2026-12-01T17:45:58Z correction review round 1 on 34acbfbf9a114190bfb13999fac8c9189988d534: 0 blocking (3 minor, accepted and written in the spec)
- 2026-12-02T06:41:11Z human: 'procedi' (go on the retentionSeconds correction; chunk 5 back to its tests)
- 2026-12-02T06:44:50Z chunk-5-review-05d1ea166b71: .git/overload/kept/feature/outbox/transactional-outbox/chunk-5-review-05d1ea166b71.md
- 2026-12-02T06:44:50Z step review chunk 5 round 2 on 05d1ea166b719fa233e9fb590d1bb4aa3e5ac6e7 (first-round inputs after the spec correction): 0 findings
- 2026-12-02T06:58:29Z chunk-6-review-1297927c5ed5: .git/overload/kept/feature/outbox/transactional-outbox/chunk-6-review-1297927c5ed5.md
- 2026-12-02T06:58:29Z step review chunk 6 round 1 on 1297927c5ed5263779ef7b5ad7bf40410c15814e: 2 findings (test), both accepted
- 2026-12-02T07:03:52Z chunk-6-review-a4848acbf2f2: .git/overload/kept/feature/outbox/transactional-outbox/chunk-6-review-a4848acbf2f2.md
- 2026-12-02T07:03:52Z step review chunk 6 round 2 on a4848acbf2f263c76ffabe14c8558c834c429ee1: 0 findings
- 2026-12-02T07:39:32Z chunk-7-review-76af4bd6a70a: .git/overload/kept/feature/outbox/transactional-outbox/chunk-7-review-76af4bd6a70a.md
- 2026-12-02T07:39:32Z step review chunk 7 round 1 on 76af4bd6a70a90363673147acfe95e757d8d37fa: 0 findings
- 2026-12-02T07:45:18Z chunk-8-review-142d34c6cc91: .git/overload/kept/feature/outbox/transactional-outbox/chunk-8-review-142d34c6cc91.md
- 2026-12-02T07:45:18Z step review chunk 8 round 1 on 142d34c6cc9115fac5abe937788be198938dd7a0: 4 findings (docs), all accepted
- 2026-12-02T07:48:16Z chunk-8-review-5c8a1cbdbcdd: .git/overload/kept/feature/outbox/transactional-outbox/chunk-8-review-5c8a1cbdbcdd.md
- 2026-12-02T07:48:16Z step review chunk 8 round 2 on 5c8a1cbdbcdd647158b1951144f4f5597e1797d1: 3 findings (docs), all accepted
- 2026-12-02T07:50:53Z chunk-8-review-b48b7beb499c: .git/overload/kept/feature/outbox/transactional-outbox/chunk-8-review-b48b7beb499c.md
- 2026-12-02T07:50:53Z step review chunk 8 round 3 on b48b7beb499cefb9429c09e33e730acbbadf7637: 0 findings
- 2026-12-02T07:55:13Z close-review-3217be24d36b: .git/overload/kept/feature/outbox/transactional-outbox/close-review-3217be24d36b.md
- 2026-12-02T07:55:13Z final review round 1 on 3217be24d36b571d3183ade4902604897226a46b: 0 blocking
- 2026-12-02T07:56:04Z lesson-critic: lesson 1 (no bracketing a clock the test does not control) keep
- 2026-12-02T08:12:56Z human at the checkpoint: 'correggilo qui, tieni la lezione e tutti i candidati' (fix the flaky handledAt test on this branch, a new chunk; keep lesson 1 and backlog candidates 1-4; candidate 5 moot)
- 2026-12-02T08:13:03Z spec correction: chunk 9 added, the handledAt test checked within a margin (Test cases, Decision 21)
- 2026-12-02T08:13:45Z map: .git/overload/kept/feature/outbox/transactional-outbox/map.md
- 2026-12-02T08:15:04Z correction-review-998dcfca9de8: .git/overload/kept/feature/outbox/transactional-outbox/correction-review-998dcfca9de8.md
- 2026-12-02T08:15:04Z correction review round 1 on 998dcfca9de80837c4d6661c02ceddc7c4169bd3: 0 blocking (1 minor, accepted: fake Date listed as rejected; the logger test named as a backlog item)
- 2026-12-02T08:50:42Z human: 'si' (go on chunk 9)
- 2026-12-02T08:54:46Z chunk-9-review-b7406037f090: .git/overload/kept/feature/outbox/transactional-outbox/chunk-9-review-b7406037f090.md
- 2026-12-02T08:54:46Z step review chunk 9 round 1 on b7406037f090205617a97129288061e9b1b2c2f8: 0 findings
- 2026-12-02T08:56:17Z close-review-3e5a0113bf75: .git/overload/kept/feature/outbox/transactional-outbox/close-review-3e5a0113bf75.md
- 2026-12-02T08:56:17Z final review round 2 on 3e5a0113bf75ae2bb597415055c0d106b43e433c: 0 blocking
- 2026-12-02T08:57:19Z human: 'ok' (go: write lesson 1 and backlog candidates 1-4, then integrate)
