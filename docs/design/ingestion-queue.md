# Ingestion job queue

Depends on firm and matter isolation being merged. Decision: [ADR-01](../adrs/ADR-01.md).

## Scope
In: job table, worker, retries, dead-lettering, status, telemetry.
Out: direct-to-S3 upload, OCR, indexed retrieval.
Until direct upload ships, the web process still buffers files and the upload limit stays 25 MB.

## Flow
1. Web validates the upload and inserts the document (`PROCESSING`).
2. Web stores the object.
3. In one transaction, web inserts the job (`QUEUED`). Response: `202`.
4. Worker claims the job, reads the object, extracts and chunks.
5. In one transaction, worker locks the job, checks its lease token, replaces the
   chunks, sets the document `READY` and the job `SUCCEEDED`.

A document still without a job after 15 minutes is marked `FAILED`.
This replaces the 10-minute stale-upload sweep.

## Table `ingestion_jobs`
| Column | Notes |
|---|---|
| `id`, `firm_id`, `document_id` | Unique per document; cascades on document delete |
| `status` | `QUEUED`, `RUNNING`, `SUCCEEDED`, `DEAD` |
| `attempts`, `max_attempts` | Default 5; incremented at claim, so crashes count |
| `run_after` | Backoff schedule |
| `lease_token`, `lease_expires_at` | New token per claim |
| `last_error_code` | Code only, never document text |
| `created_at`, `updated_at` | Queue age and duration |

## Claim and lease
- Eligible: `QUEUED` with `run_after <= now()`, or `RUNNING` with an expired lease.
- Order by `run_after`; skip firms already at their running limit (default 2).
- Lease 60 s, heartbeat every 20 s, poll every 2 s with jitter.
- All lease times come from the database clock.
- Extraction runs in a child process with a memory cap and hard timeout, so
  parsing cannot starve the heartbeat or take down the worker.

## Failures
| Case | Behaviour |
|---|---|
| Encrypted, corrupt, empty or over the page limit | Document `FAILED`, job `DEAD`, no retry |
| Storage or database error | Retry: 30 s doubling, capped at 15 min, with jitter |
| Attempts exhausted | Job `DEAD`, document `FAILED`, alert |
| Worker crash or hang | Lease expires; another worker claims |
| Old worker finishes late | Lease token mismatch; its write is rejected |
| Document deleted while processing | Job is gone; worker discards its result |
| `SIGTERM` | Stop claiming; release the lease without using an attempt |

## Security
- Separate `ca_worker` login that the web login cannot assume.
- It may claim across firms on `ingestion_jobs` only.
- Document and chunk access is limited by row-level security to the firm and
  document of the claimed job. It has no access to auth tables or messages.
- This limits coding errors, not a fully compromised worker, which can set its
  own context.
- The housekeeping role loses its stale-upload rights except for jobless uploads.

## Observability
| Signal | Alert |
|---|---|
| Oldest eligible job age | Over 5 min |
| Dead jobs | Any |
| Retry rate | Over 10% in 15 min |
| Worker heartbeat | Missing for 2 min |
| Stage duration, pages, bytes | Dashboard only |

Structured logs carry job, document and firm IDs. No filenames or text.
Thresholds are starting values, to be tuned on load tests.

## Rollout and rollback
1. Additive migration.
2. Deploy the worker; it idles.
3. Set `INGESTION_MODE=queue` on web.

Rollback: set `INGESTION_MODE=sync` and leave the worker running to drain.
Existing `PROCESSING` rows without jobs are failed by the sweep and re-uploaded.

## Acceptance tests
- Kill the worker mid-job: one final set of chunks, document `READY`.
- Two workers, one job: one successful write.
- Expired lease holder cannot commit.
- Delete during processing leaves no chunks or objects.
- Poison file reaches `DEAD` after the attempt limit; other jobs continue.
- One firm's backlog does not stop another firm's job.
- Web login cannot assume `ca_worker`; worker cannot read another firm's document
  within a job context.
