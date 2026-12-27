import { sql } from "drizzle-orm";
import {
  foreignKey,
  index,
  primaryKey,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { firmMemberships, firms } from "./auth-schema";

/**
 * Explicit DB-level lifecycle states.
 *
 * Keeping these states in Postgres prevents arbitrary status strings
 * from leaking into persistence.
 */
export const documentStatusEnum = pgEnum("document_status", [
  "PROCESSING",
  "READY",
  "FAILED",
]);

/**
 * Chat roles that are persisted in history.
 *
 * Tool activity is deliberately not modeled here yet;
 * that belongs to the agent orchestration.
 */
export const messageRoleEnum = pgEnum("message_role", [
  "USER",
  "ASSISTANT",
]);

/**
 * Final state of an assistant answer. Persisted so every answer, including
 * failed or partial ones, is explicit in history.
 */
export const answerStatusEnum = pgEnum("answer_status", [
  "ANSWERED",
  "PARTIAL",
  "NO_EVIDENCE",
  "NO_PASSAGES",
  "MODEL_ERROR",
  "ABORTED",
]);

// Filled from the transaction context; NULL (rejected) without one.
const tenantFirmId = () =>
  uuid("firm_id").notNull().default(sql`nullif(current_setting('app.firm_id', true), '')::uuid`);

export const matters = pgTable("matters", {
  id: uuid("id").primaryKey(),
  firmId: tenantFirmId().references(() => firms.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("matters_firm_id_uq").on(t.firmId, t.id)]);

export const matterMembers = pgTable("matter_members", {
  matterId: uuid("matter_id").notNull(),
  firmId: tenantFirmId(),
  userId: text("user_id").notNull(),
}, (t) => [
  primaryKey({ columns: [t.matterId, t.userId] }),
  foreignKey({ name: "matter_members_matter_fk", columns: [t.firmId, t.matterId], foreignColumns: [matters.firmId, matters.id] }).onDelete("cascade"),
  foreignKey({ name: "matter_members_member_fk", columns: [t.firmId, t.userId], foreignColumns: [firmMemberships.firmId, firmMemberships.userId] }).onDelete("cascade"),
]);

/** Append-only record of sensitive actions. No foreign keys, so history survives. */
export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey(),
  firmId: tenantFirmId(),
  userId: text("user_id").notNull(),
  action: text("action").notNull(),
  targetId: text("target_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("audit_log_firm_created_idx").on(t.firmId, t.createdAt)]);

/**
 * Uploaded contracts.
 *
 * extractedText and sourceMap remain nullable because a document can
 * exist in PROCESSING or FAILED state before extraction completes.
 */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey(),

    firmId: tenantFirmId(),

    matterId: uuid("matter_id").notNull(),

    filename: text("filename").notNull(),

    mimeType: text("mime_type").notNull(),

    status: documentStatusEnum("status")
      .notNull()
      .default("PROCESSING"),

    /**
     * Object-storage key for the original PDF/DOCX.
     */
    storageKey: text("storage_key").notNull(),

    /**
     * Human-readable reason when status is FAILED. Null otherwise.
     */
    failureReason: text("failure_reason"),

    /**
     * Canonical extracted text used by retrieval and evidence verification.
     */
    extractedText: text("extracted_text"),

    /**
     * Renderer/source metadata used later to resolve verified text
     * back to PDF/DOCX locations for citation highlighting.
     */
    sourceMap: jsonb("source_map"),

    createdAt: timestamp("created_at", {
      withTimezone: true,
    })
      .notNull()
      .defaultNow(),

    updatedAt: timestamp("updated_at", {
      withTimezone: true,
    })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("documents_created_at_idx").on(table.createdAt),
    index("documents_status_idx").on(table.status),
    index("documents_matter_idx").on(table.matterId),
    foreignKey({
      name: "documents_matter_fk", columns: [table.firmId, table.matterId],
      foreignColumns: [matters.firmId, matters.id],
    }),
  ],
);

/**
 * Storage objects whose document rows are already deleted.
 *
 * Written in the same transaction as the delete, so an object removal that
 * fails is retried instead of leaving confidential files behind unnoticed.
 */
export const pendingObjectDeletions = pgTable("pending_object_deletions", {
  id: uuid("id").primaryKey(),

  firmId: tenantFirmId(),

  storageKey: text("storage_key").notNull(),

  attempts: integer("attempts").notNull().default(0),

  lastError: text("last_error"),

  createdAt: timestamp("created_at", {
    withTimezone: true,
  })
    .notNull()
    .defaultNow(),
});

/**
 * Deterministic chunks created from canonical extracted text.
 *
 * startOffset/endOffset let later retrieval return the exact source
 * range without trusting model-generated offsets.
 */
export const documentChunks = pgTable(
  "document_chunks",
  {
    id: uuid("id").primaryKey(),

    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, {
        onDelete: "cascade",
      }),

    chunkIndex: integer("chunk_index").notNull(),

    text: text("text").notNull(),

    startOffset: integer("start_offset").notNull(),

    endOffset: integer("end_offset").notNull(),

    /**
     * Approximate token count used for retrieval/prompt budgeting.
     * It is intentionally not tied to a provider tokenizer.
     */
    tokenEstimate: integer("token_estimate").notNull(),
  },
  (table) => [
    // Prevent a file from accidentally generating duplicate sequence blocks.
    uniqueIndex("document_chunks_document_index_uq").on(
      table.documentId,
      table.chunkIndex,
    ),
    index("document_chunks_document_idx").on(table.documentId),
  ],
);

/**
 * Per-document conversation history.
 *
 * documentIds is an array because one message can belong to a
 * multi-document question.
 */
export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey(),

    documentIds: uuid("document_ids").array().notNull(),

    role: messageRoleEnum("role").notNull(),

    content: text("content").notNull(),

    /**
     * Populated later with server-verified citation objects.
     * Nullable because user messages have no citations.
     */
    citations: jsonb("citations"),

    /**
     * Final answer state. Null for user messages.
     */
    status: answerStatusEnum("status"),

    /**
     * Claim counts and rejection reasons for the answer. Null for user messages.
     */
    diagnostics: jsonb("diagnostics"),

    createdAt: timestamp("created_at", {
      withTimezone: true,
    })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("messages_created_at_idx").on(table.createdAt),

    /**
     * GIN supports efficient membership/containment queries over
     * the document UUID array when multi-document history is queried.
     */
    index("messages_document_ids_gin_idx").using(
      "gin",
      table.documentIds,
    ),
  ],
);

export type Document = typeof documents.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;

export type DocumentChunk = typeof documentChunks.$inferSelect;
export type NewDocumentChunk = typeof documentChunks.$inferInsert;

export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;

export * from "./auth-schema";
