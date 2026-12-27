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

vi.mock("@/server/documents/citation-location", () => ({
  resolveCitationTarget: vi.fn(),
}));

import { resolveCitationTarget } from "@/server/documents/citation-location";
import { GET } from "@/app/api/documents/[id]/citation/route";

const documentId = "9b3e1e74-06b1-4d95-9fe0-b7c5a8fc8a90";

function requestFor(search = "") {
  return new Request(
    `http://localhost/api/documents/${documentId}/citation${search}`,
  );
}

describe("citation route", () => {
  it("returns a verified citation target", async () => {
    vi.mocked(resolveCitationTarget).mockResolvedValueOnce({
      documentId,
      mimeType: "application/pdf",
      quote: "Payment is due.",
      occurrence: 1,
      match: {
        startOffset: 16,
        endOffset: 31,
        text: "Payment is due.",
      },
      locations: [
        {
          pageNumber: 2,
          startOffset: 16,
          endOffset: 31,
          text: "Payment is due.",
        },
      ],
    });

    const response = await GET(
      requestFor("?quote=Payment%20is%20due.&occurrence=1"),
      { params: Promise.resolve({ id: documentId }) },
    );

    expect(response.status).toBe(200);
    expect((await response.json()).target.occurrence).toBe(1);
    expect(resolveCitationTarget).toHaveBeenCalledWith(
      documentId,
      "Payment is due.",
      1,
    );
  });

  it("returns 404 when the citation cannot be verified", async () => {
    vi.mocked(resolveCitationTarget).mockResolvedValueOnce(null);

    const response = await GET(
      requestFor("?quote=Not%20in%20contract"),
      { params: Promise.resolve({ id: documentId }) },
    );

    expect(response.status).toBe(404);
  });

  it("rejects invalid citation parameters", async () => {
    const response = await GET(
      requestFor("?quote=&occurrence=-1"),
      { params: Promise.resolve({ id: documentId }) },
    );

    expect(response.status).toBe(400);
    expect(resolveCitationTarget).not.toHaveBeenCalled();
  });

  it("rejects an invalid document id", async () => {
    const response = await GET(
      new Request(
        "http://localhost/api/documents/not-a-uuid/citation?quote=ok",
      ),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );

    expect(response.status).toBe(400);
  });
});
