CREATE TYPE "public"."answer_status" AS ENUM('ANSWERED', 'PARTIAL', 'NO_EVIDENCE', 'NO_PASSAGES', 'MODEL_ERROR', 'ABORTED');--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "status" "answer_status";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "diagnostics" jsonb;