# Task journal

branch: docs/outbox/readme-idempotent-example
tier: S
command: task
phase: close/check
base: 486b3e2
started: 2026-12-02T11:56:29Z
verify_red_streak: 0

## Intent

### Intent

Backlog item (.workflow/backlog.md):
- **`@enardo/outbox`'s README illustrates `IdempotentEventHandler` with an email.** Its example handler sends a welcome mail, the one effect outside the transaction the wrapper does not cover; a database write in the handler's transaction would show what the wrapper guarantees.

Problem: the README's example of IdempotentEventHandler (packages/outbox/README.md, "Make the handlers idempotent") wraps `sendWelcomeMail`, an effect the wrapper does not protect.

Goal: replace it with a handler writing to the database through the `transaction` it receives: a read-model projection, `updateCatalogView`, name `"update-catalog-view"`. The sentence on effects outside the transaction (email, HTTP) stays.

Decisions of the human: "sì, va bene la proiezione, S confermato" (projection example, tier S).

Constraints: docs only; remove the backlog item in the same task.

## Open findings

## Lesson candidates

## Backlog candidates

## Log

- 2026-12-02T11:56:29Z opened on 486b3e2 of main
