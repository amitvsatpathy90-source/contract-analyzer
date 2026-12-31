# ADR-01: Asynchronous ingestion through a Postgres job queue

**Status:** Proposed

## Context
Ingestion runs inside the upload request. Documents of 300+ pages and 30+ MB
(targets: 100 MB, 1,000 pages) need retries, crash recovery and bounded memory.

## Decision
A job table in Postgres, claimed with `FOR UPDATE SKIP LOCKED` under a lease,
processed by a separate worker process. The job is inserted in the same
transaction that marks the upload as stored.

## Alternatives
| Option | Why not now |
|---|---|
| SQS with a transactional outbox | More infrastructure; no current throughput need |
| Work inside the web process after responding | Lost on restart; competes with requests |

## Consequences
- Delivery is at least once: processing must be idempotent and fenced.
- Upload returns `202`; clients poll document status.
- Queue load shares the primary database.
- Per-firm concurrency limits are approximate under concurrent claims.

## Revisit when
Sustained queue age breaches its target with workers scaled out, or queue
traffic measurably affects request latency.
