import { describe, expect, it } from "vitest";

import { locateClaimQuote } from "@/server/documents/claim-evidence";

const documentId = "9b3e1e74-06b1-4d95-9fe0-b7c5a8fc8a90";

function locate(
  documentText: string,
  quote: string,
  passageNumber: number | undefined,
  passages: { startOffset: number; endOffset: number }[],
) {
  return locateClaimQuote({
    documentId,
    documentText,
    quote,
    passageNumber,
    passages,
  });
}

describe("locateClaimQuote", () => {
  const text = "Payment is due in thirty days. Payment is due in thirty days.";
  const first = { startOffset: 0, endOffset: 30 };
  const second = { startOffset: 31, endOffset: text.length };

  it("rejects quotes that are too short to be evidence", () => {
    expect(locate(text, "the", 1, [first])).toEqual({
      ok: false,
      reason: "QUOTE_TOO_SHORT",
    });
  });

  it("requires a valid passage reference", () => {
    expect(locate(text, "Payment is due in thirty days.", undefined, [first]))
      .toMatchObject({ reason: "MISSING_PASSAGE_REFERENCE" });
    expect(locate(text, "Payment is due in thirty days.", 3, [first]))
      .toMatchObject({ reason: "INVALID_PASSAGE_REFERENCE" });
  });

  it("rejects text that is not in the document", () => {
    expect(locate(text, "Payment is due in ninety days.", 1, [first]))
      .toMatchObject({ reason: "QUOTE_NOT_FOUND" });
  });

  it("rejects a quote found only outside the cited passage", () => {
    const body = "Clause one applies here. Clause two says payment is due.";
    expect(
      locate(body, "Clause two says payment is due.", 1, [
        { startOffset: 0, endOffset: 24 },
      ]),
    ).toMatchObject({ reason: "QUOTE_OUTSIDE_PASSAGE" });
  });

  it("returns the occurrence inside the cited passage", () => {
    const result = locate(text, "Payment is due in thirty days.", 2, [
      first,
      second,
    ]);

    expect(result).toMatchObject({ ok: true, occurrence: 1 });
  });

  it("warns when a negation sits outside the quote", () => {
    const body = "He did not see the accused at the scene.";
    const result = locate(body, "see the accused at the scene", 1, [
      { startOffset: 0, endOffset: body.length },
    ]);

    expect(result).toMatchObject({
      ok: true,
      warnings: ["NEGATION_OUTSIDE_QUOTE"],
      context: { text: body },
    });
  });

  it("does not warn when the quote carries the whole sentence", () => {
    const body = "He did not see the accused at the scene.";
    const result = locate(body, body, 1, [
      { startOffset: 0, endOffset: body.length },
    ]);

    expect(result).toMatchObject({ ok: true, warnings: [] });
  });

  it("detects Hindi negation outside the quote", () => {
    const body = "उसने आरोपी को घटनास्थल पर नहीं देखा।";
    const result = locate(body, "आरोपी को घटनास्थल पर", 1, [
      { startOffset: 0, endOffset: body.length },
    ]);

    expect(result).toMatchObject({
      ok: true,
      warnings: ["NEGATION_OUTSIDE_QUOTE"],
    });
  });

  it("does not split a sentence at a decimal point", () => {
    const body = "The rate is 3.5 percent per month unless waived.";
    const result = locate(body, "percent per month unless waived", 1, [
      { startOffset: 0, endOffset: body.length },
    ]);

    expect(result).toMatchObject({ ok: true, context: { text: body } });
  });
});
