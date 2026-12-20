import {
  verifyEvidenceInText,
  type EvidenceMatch,
} from "./evidence";

/** Minimum word count for a quote to count as evidence. */
export const MIN_QUOTE_TOKENS = 4;

/** Maximum characters of sentence context kept on each side of a quote. */
const MAX_CONTEXT_CHARS = 1500;

const TOKEN_PATTERN = /[\p{L}\p{M}\p{N}]+/gu;

// English and Hindi negators; matched as whole words only.
const NEGATION_PATTERN =
  /(?<![\p{L}\p{M}\p{N}])(?:not|no|never|neither|nor|none|nobody|nothing|without|cannot|नहीं|नही|नहि|न|मत|बिना)(?![\p{L}\p{M}\p{N}])|n['’]t(?![\p{L}])/iu;

export type ClaimRejection =
  | "EMPTY_ANSWER"
  | "QUOTE_TOO_SHORT"
  | "MISSING_PASSAGE_REFERENCE"
  | "INVALID_PASSAGE_REFERENCE"
  | "QUOTE_NOT_FOUND"
  | "QUOTE_OUTSIDE_PASSAGE";

export type CitationWarning = "NEGATION_OUTSIDE_QUOTE";

export interface SourceSpan {
  startOffset: number;
  endOffset: number;
}

export interface CitationContext extends SourceSpan {
  text: string;
}

export interface LocatedQuote {
  /** Occurrence index among all document matches, used by the citation route. */
  occurrence: number;
  match: EvidenceMatch;
  context: CitationContext;
  warnings: CitationWarning[];
}

export type ClaimQuoteResult =
  | ({ ok: true } & LocatedQuote)
  | { ok: false; reason: ClaimRejection };

/**
 * Counts letter/number runs, so Devanagari words count like Latin ones.
 */
export function countTokens(text: string): number {
  return (text.normalize("NFKC").match(TOKEN_PATTERN) ?? []).length;
}

function isSentenceEnd(text: string, index: number): boolean {
  const character = text[index];

  if (".!?।॥".includes(character)) {
    // Require whitespace or end of text, so "3.5" is not a boundary.
    return index + 1 >= text.length || /\s/u.test(text[index + 1]);
  }

  return character === "\n" && index > 0 && text[index - 1] === "\n";
}

function findSentenceStart(text: string, from: number): number {
  const limit = Math.max(0, from - MAX_CONTEXT_CHARS);

  for (let index = from - 1; index > limit; index -= 1) {
    if (isSentenceEnd(text, index)) {
      let start = index + 1;

      while (start < from && /\s/u.test(text[start])) {
        start += 1;
      }

      return start;
    }
  }

  return limit;
}

function findSentenceEnd(text: string, from: number): number {
  const limit = Math.min(text.length, from + MAX_CONTEXT_CHARS);

  for (let index = Math.max(0, from - 1); index < limit; index += 1) {
    if (isSentenceEnd(text, index)) {
      return text[index] === "\n" ? index : index + 1;
    }
  }

  return limit;
}

/**
 * Checks that a model-supplied quote is exact text inside the cited passage.
 *
 * Locating a quote does not prove it supports the claim. The result carries
 * the enclosing sentence and warns when that sentence has a negation outside
 * the quote, so a reader sees what the quote left out.
 *
 * @param documentText Full extracted document text.
 * @param quote Quote supplied by the model.
 * @param passageNumber 1-based passage number supplied by the model.
 * @param passages Passages that were actually sent to the model, in order.
 */
export function locateClaimQuote(input: {
  documentId: string;
  documentText: string;
  quote: string;
  passageNumber: number | undefined;
  passages: SourceSpan[];
}): ClaimQuoteResult {
  const { documentId, documentText, quote, passageNumber, passages } = input;

  if (countTokens(quote) < MIN_QUOTE_TOKENS) {
    return { ok: false, reason: "QUOTE_TOO_SHORT" };
  }

  if (!passageNumber) {
    return { ok: false, reason: "MISSING_PASSAGE_REFERENCE" };
  }

  const passage = passages[passageNumber - 1];

  if (!Number.isInteger(passageNumber) || !passage) {
    return { ok: false, reason: "INVALID_PASSAGE_REFERENCE" };
  }

  const { matches } = verifyEvidenceInText(documentId, documentText, quote);

  if (matches.length === 0) {
    return { ok: false, reason: "QUOTE_NOT_FOUND" };
  }

  const match = matches.find(
    (candidate) =>
      candidate.startOffset >= passage.startOffset &&
      candidate.endOffset <= passage.endOffset,
  );

  if (!match) {
    return { ok: false, reason: "QUOTE_OUTSIDE_PASSAGE" };
  }

  const contextStart = findSentenceStart(documentText, match.startOffset);
  const contextEnd = findSentenceEnd(documentText, match.endOffset);
  const outside =
    documentText.slice(contextStart, match.startOffset) +
    " " +
    documentText.slice(match.endOffset, contextEnd);

  return {
    ok: true,
    occurrence: matches.indexOf(match),
    match,
    context: {
      startOffset: contextStart,
      endOffset: contextEnd,
      text: documentText.slice(contextStart, contextEnd),
    },
    warnings: NEGATION_PATTERN.test(outside) ? ["NEGATION_OUTSIDE_QUOTE"] : [],
  };
}
