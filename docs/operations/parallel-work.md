# Parallel backend implementation — 2026-10-13

Historical record: file ownership and repository state below describe that implementation phase. Current development rules and sequencing are in [AGENTS.md](../../AGENTS.md) and [ROADMAP.md](../../ROADMAP.md).

Scope: P1 restricted local files/evidence, P2 bounded delegation, P3 validated meeting artifacts, integrated offline with Faux. Calendar, real model, external actions, UI and deployment remain outside this implementation.

Ruling: The existing P0/P0b chat owns all existing files, including domain.ts, product-store.ts, runtime/*, tasks/*, bootstrap.ts, API, Web, tests and progress.md. This chat adds separate extension modules and composition; no Git repository exists and no Git initialization is requested.

Integration exception: final typecheck found the concurrent chat's new `fauxToolCall('create_bot', profile, ...)` incompatible with JsonObject. The coordinator made only the exact `profile` → `{ ...profile }` call-site adaptation; behavior and the rest of that file were preserved.

Frozen contract: src/contracts/work.ts. All workers read this first; request changes from the coordinator rather than editing it.

| Owner | Exclusive paths |
|---|---|
| Agent A | src/capabilities/gateway.ts, src/connectors/port.ts, src/connectors/local-files.ts, src/evidence/service.ts, tests/work-gateway.test.ts |
| Agent B | src/bots/delegation.ts, tests/work-delegation.test.ts |
| Agent C | src/meetings/service.ts, src/artifacts/service.ts, tests/work-meeting.test.ts |
| Coordinator | src/contracts/work.ts, src/storage/work-store.ts, src/tasks/work-admission.ts, src/app/work-application.ts, tests/work-store.test.ts, tests/work-integration.test.ts, tests/work-recovery.test.ts, scripts/work-demo.ts, scripts/work-recovery-worker.ts, this document |

Integration requirements: persistent extension state, trustworthy grants/context, provenance and revocation, shared non-refundable parent budget, stable child identity, concurrency 2, cancellation, partial results, historical revision handling, atomic artifact file publication, and same-transaction artifact registration/WorkRun completion. Existing Pi hosts remain single-instance. Tests use temporary data directories only.

## Integrated behavior

- `openWorkApplication` composes the existing single Pi host with an independent `work.sqlite`; it does not edit the original bootstrap, runtime, TaskService, HTTP API or Web UI.
- `ScopedTaskAdmission` uses the existing product store contract to create the child Task, its empty history, reserved request limit, message and Outbox in one SQLite transaction. A stable child key repairs the gap between product admission and extension mapping. No post-admission patch is needed.
- `WorkDatabase` adds nested savepoints for atomic delegation + budget reservation. Interrupted reservations remain counted, including after revision changes; the root has 12 requests, default 6 per specialist.
- Bot creation does not grant tools. A trusted local caller explicitly registers a canonical source directory, grants its use to a Bot, creates a WorkRun, and registers an invocation context. The model cannot supply its own authority.
- Specialist inputs contain only assigned evidence excerpts and the objective, not prior Bot chats. Context truncation is labelled; Faux responses are `partial` with an explicit uncertainty and no fabricated findings.
- Qualified Artifact registration and parent state are committed together. Missing owner/deadline, conflicts, uncertainties or incomplete child results keep the parent `partial`. Source revocation blocks future evidence access and publication.
- `close()` suspends local delegation callers, preserves running records and closes the Pi host. `recover()` resumes stable children and reconciles complete artifact manifests. SIGKILL recovery does not recreate completed children.

## Run locally

Use Node 24 or newer and the existing installed dependencies:

```sh
node --import tsx scripts/work-demo.ts
```

The demo creates an isolated temporary directory, synthetic notes, two Faux specialist runs, a source-backed meeting Markdown artifact and `acceptance.json`. An optional output path must be a new directory:

```sh
node --import tsx scripts/work-demo.ts outputs/my-work-acceptance
```

This CLI is the accessible integration entry. Current HTTP/Web routes are still owned by the P0/P0b chat and have not been extended. Calling the trusted composition API requires host code; it is not a model-accessible administrative API.

Meeting input is provided structured content, validated extractively against live evidence. This implementation does not claim that Faux extracted or researched a meeting. A deadline unsupported by source remains null; date-only/relative deadlines are not promoted to invented clock times.

## Acceptance evidence

Final integrated verification on 2026-10-13 (Node 24):

- `pnpm typecheck`: passed.
- `pnpm test`: 12 files, 116 tests passed. This includes 95 extension tests and 21 current baseline tests from the other chat, including its natural Bot-creation changes.
- `pnpm build`: passed; server TypeScript and current Vite Web build complete.
- `scripts/work-demo.ts outputs/work-acceptance-20261013-final`: passed. Two durable Faux children, 4 actual Faux requests, observed maximum concurrency 2, 12 shared reserved requests. Parent and specialist summaries remain `partial`.
- Real SIGKILL after the first child completed and the second entered a durable tool: restored 2 original task/conversation identities, exactly 1 reply each; a further restart made no new model requests.
- Graceful host close/reopen, propagated parent cancellation, one-child budget exhaustion, stale revision exclusion, atomic admission rollback, artifact registration rollback, revoked snapshots/artifact inspection, old artifact replay, source traversal/symlink/race checks and source-supported deadlines are covered.

Delivered sample: [meeting result](../../outputs/work-acceptance-20261013-final/meeting-result.md), [synthetic source](../../outputs/work-acceptance-20261013-final/source/meeting-notes.txt). The local execution receipt `outputs/work-acceptance-20261013-final/acceptance.json` includes source URI, hash and read time; it is a generated local export excluded from Git. Source content is explicitly synthetic.

Boundary: no real model, Calendar connector, external write or deployment was performed. Existing HTTP/Web was not extended. Artifact ancestry checks reject detected swaps before registration; writes are not descriptor-relative, so the application data directory must remain host-controlled.

Status: shared contracts, three parallel modules, composition, CLI delivery and offline acceptance complete. This is not a declaration that the full P1–P7 MVP or real-source/model acceptance is complete.
