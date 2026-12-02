# Task journal

branch: feature/email/in-memory-test-sender
tier: L
command: task
phase: close/write
base: 28c3feb
started: 2026-12-02T09:06:10Z
verify_red_streak: 0

spec: .workflow/specs/2026-12-02-email-test-sender.md

## Intent

### Intent: test sender for @enardo/email

#### Problem
Consumers of @enardo/email have no ready-made double of the send port for their tests: they write their own fake, or run the real adapter.

#### Goal
A test sender in @enardo/email that implements `EmailSender` and records the messages instead of sending them:
- keeps every sent message in memory, in order;
- reads them: all, the last one, those for a recipient;
- clears them between tests;
- can be configured to fail with the send errors @enardo/email defines, so callers can test their error paths and retries.

Exported from a dedicated subpath, `@enardo/email/testing`, so it stays out of production bundles. No dependency on nodemailer nor on a test runner.

Tests: a recorded send with recipient, subject, text and HTML; clearing; a configured failure that respects the port's contract.

#### Decisions of the human (2026-12-02)
1. Subpath export `@enardo/email/testing`. No ADR: "non serve ADR, anzi, puoi eliminare la regola dal `CLAUDE.md`. Non vedo perché dovrebbe essere una regola" — the "One entry point, `src/index.ts` → `dist/index.mjs` + `.d.mts`" rule of the root CLAUDE.md is removed (not replaced by a subpath rule).
2. No changelog: bump the version to 1.1.0 (minor, new API). "come gestire i changelog lo decideremo più avanti. Magari potrebbe essere un elemento del backlog?" — how to keep changelogs is a backlog candidate.
3. Failure configuration: a fixed error for every send (`failWith(error)`), an error for the next N sends (`failNext(error, n?)`, for retries), a reset (`succeed()`). The error is an `EmailSendFailedError` or `EmailRecipientsRefusedError` the test builds. Agreed.
4. A failed send is not recorded among the sent messages; an attempt count is available separately (`attempts`). Agreed.
5. The double validates as the port's contract says: empty `to` or empty address → `InvalidEmailMessageError`; non-string content → `TypeError`. It records a frozen copy of message and `tags`. Agreed.
6. Recipient filter: case-insensitive match on `address`, on `to` only (not `from`, not `replyTo`). Agreed.

Tier: L, confirmed by the human.

#### Backlog item worked
None.

## Open findings

## Lesson candidates

## Backlog candidates

## Log

- 2026-12-02T09:06:10Z opened on 28c3feb of main
- 2026-12-02T09:06:10Z map: .git/overload/kept/feature/email/in-memory-test-sender/map.md
- 2026-12-02T09:06:16Z human: subpath @enardo/email/testing, no ADR: 'non serve ADR, anzi, puoi eliminare la regola dal CLAUDE.md. Non vedo perché dovrebbe essere una regola'
- 2026-12-02T09:06:16Z human: no changelog, bump to 1.1.0: 'come gestire i changelog lo decideremo più avanti. Magari potrebbe essere un elemento del backlog?'
- 2026-12-02T09:06:16Z human: ok to failWith/failNext/succeed, failed sends not recorded (attempts apart), validation as the port's contract with frozen copies, recipient filter case-insensitive on to only; tier L confirmed
- 2026-12-02T09:08:33Z probe: tsdown --entry.index/--entry.testing gives dist/testing.mjs+.d.mts; classes and types in one shared chunk, instanceof holds across subpaths; bundler and nodenext resolve
- 2026-12-02T09:08:59Z size: 4 chunks, fits one L
- 2026-12-02T09:11:44Z spec-review-dd1ebb5a7fd3: .git/overload/kept/feature/email/in-memory-test-sender/spec-review-dd1ebb5a7fd3.md
- 2026-12-02T09:11:44Z spec review round 1 on dd1ebb5a7fd326562f47389bbbd1627b8d9851cc: 0 blocking
- 2026-12-02T09:12:33Z spec review round 1: all minors accepted and fixed in the spec; no further round
- 2026-12-02T09:13:15Z split: 4 chunks (3 test-first, 1 no test-first)
- 2026-12-02T09:37:43Z human: 'Approvo, tieni 1 e 2 come voce a sé' — spec approved; backlog: changelog handling, verify check of exports as its own item
