import { describe, expect, it, vi } from "vitest";

vi.mock("@/server/db/scope", () => ({
  runAs: (_actor: unknown, work: () => unknown) => work(),
  scoped: vi.fn(async () => undefined),
  audit: vi.fn(),
}));
vi.mock("@/server/matters", () => ({ canSeeMatter: vi.fn(async () => true) }));
vi.mock("@/server/auth/guard", () => ({
  ALL_ROLES: [],
  requireActor: vi.fn(async () => ({ actor: { userId: "u", firmId: "00000000-0000-4000-8000-000000000001", role: "lawyer" } })),
}));

vi.mock("@/server/documents/ingestion", () => ({
  DocumentIngestionError: class extends Error {},
  ingestDocument: vi.fn(),
}));

vi.mock("@/server/documents/library", () => ({
  listDocuments: vi.fn(),
  runDocumentHousekeeping: vi.fn(),
}));

import { POST } from "@/app/api/documents/route";
import { ingestDocument } from "@/server/documents/ingestion";
import { UploadTooLargeError } from "@/server/documents/validation";

function uploadRequest(headers: Record<string, string> = {}) {
  const body = new FormData();
  body.set("matterId", "00000000-0000-4000-8000-000000000002");
  body.set("file", new File(["%PDF-1.4"], "contract.pdf"));

  return new Request("http://localhost/api/documents", {
    method: "POST",
    body,
    headers,
  });
}

describe("POST /api/documents limits", () => {
  it("rejects a declared body size over the limit before reading it", async () => {
    const response = await POST(
      uploadRequest({ "content-length": String(500 * 1024 * 1024) }),
    );

    expect(response.status).toBe(413);
    expect(ingestDocument).not.toHaveBeenCalled();
  });

  it("maps an oversized file found during validation to 413", async () => {
    vi.mocked(ingestDocument).mockRejectedValueOnce(
      new UploadTooLargeError(25 * 1024 * 1024),
    );

    const response = await POST(uploadRequest());

    expect(response.status).toBe(413);
  });
});
