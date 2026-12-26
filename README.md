Contract Analyzer

A backend for analysing legal contracts using PDF/DOCX documents.

Implemented:
- PDF/DOCX upload, validation, extraction and storage
- Deterministic chunking and lexical retrieval
- Server-side, whitespace-tolerant citation verification
- Streaming chat with persisted per-document history
- Document list, retrieval and deletion APIs
- Local and S3-compatible object storage

Citation verification:
The model returns an answer and source quotes.
The server checks each quote against the document's stored extracted text.
Whitespace differences are normalized.
Unverified quotes are discarded.
The server derives the actual source offsets; model-generated positions are not trusted.

Design:
The implementation uses deterministic retrieval and a small set of reusable backend components instead of introducing a vector database or embedding pipeline.

Status:
The core backend is implemented, but the assignment is only partially complete.
The application UI, citation highlighting, multi-document Q&A, contract comparison, and Part C agentic research are still pending.

## Authentication

Sign-up is invite-only and two-factor authentication is mandatory.

1. Set `BETTER_AUTH_SECRET` (`openssl rand -base64 32`) and `BETTER_AUTH_URL` in `.env`.
2. `pnpm db:migrate`
3. `pnpm firm:bootstrap "<firm name>" <admin email>`, then open the printed link.
4. Remove a user with `pnpm firm:revoke <email>`.

Documents are not yet isolated per firm or matter: do not load real client data.
In deployment, the reverse proxy must overwrite `x-forwarded-for`, or rate limits can be bypassed.
