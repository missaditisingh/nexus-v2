/**
 * Validates what the model returns, before any of it reaches an edition.
 *
 * WHY THIS EXISTS
 * Article text fetched from the open internet is interpolated into the SYNTH
 * prompt (pipeline.mjs:608-625). Reddit is in the source list and anyone can
 * write to it. So nothing the model returns is trusted on shape alone: a reply
 * is data from an untrusted path, not a result.
 *
 * WHAT IT GUARANTEES
 *   - tag is one of the 26 tags assignTag() can produce, or it is refused
 *   - headline is a single-line string within a sane length, or it is refused
 *   - summary is a string within a sane length, or it is refused
 *   - relevanceScore is a finite number in range, or it is refused
 *   - optionally, the headline shares some vocabulary with the source text,
 *     which is the faithfulness rule from the case rubric, enforced in code
 *
 * WHAT IT DOES NOT GUARANTEE
 * A short, plausible, well-formed headline that happens to have been written
 * by whoever wrote the source article is indistinguishable from a good rewrite
 * by shape alone. Closing that needs a second model pass or a stricter
 * provenance check. It is named in the design notes as still open.
 *
 * FAILURE MODE, ON PURPOSE
 * This never throws and never rejects a whole item. A refused field costs one
 * field, and the caller falls back to the value it computed itself. If enough
 * fields are refused that the edition drops below the publish gate's floor,
 * validate-edition.mjs stops the run. Two guardrails, two different scales.
 */

/** Every tag assignTag() in pipeline.mjs can return. */
export const KNOWN_TAGS = new Set([
  'AEROSPACE', 'ARCHITECTURE', 'BENCHMARK', 'BIOTECH', 'COMMODITIES', 'DATASET',
  'DISCLOSURE', 'EARNINGS', 'EQUITIES', 'FILING', 'FRONTIER', 'GEOPOLITICS',
  'INFRASTRUCTURE', 'IPO', 'M&A', 'MACRO', 'MARKETS', 'PARTNERSHIP', 'PHYSICS',
  'POLICY', 'REASONING', 'REGULATORY', 'RESEARCH', 'SCIENCE', 'TITANS', 'VENTURE',
]);

export const MAX_HEADLINE_CHARS = 180;
export const MAX_SUMMARY_CHARS = 900;
export const MIN_SCORE = 0;
export const MAX_SCORE = 10;

/**
 * Minimum token overlap between the returned headline and the source text.
 * Deliberately low. The source text is long, so a faithful rewrite shares
 * entity names and numbers with it easily. This only catches a headline that
 * has nothing to do with the article it claims to summarise.
 */
export const MIN_SOURCE_OVERLAP = 0.04;

function asTrimmedString(v) {
  return typeof v === 'string' ? v.trim() : null;
}

/**
 * @param {unknown} parsed  whatever JSON.parse gave us from the model
 * @param {object} [opts]
 * @param {string} [opts.sourceText]  headline + body of the source item
 * @param {(a: string, b: string) => number} [opts.overlapFn]  similarity 0..1
 * @param {number} [opts.minOverlap]
 * @returns {{headline: string|null, summary: string|null, tag: string|null,
 *            relevanceScore: number|null, rejected: string[]}}
 *          Any null field means "use your own computed value instead."
 */
export function validateSynthReply(parsed, opts = {}) {
  const rejected = [];
  const out = { headline: null, summary: null, tag: null, relevanceScore: null, rejected };

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    rejected.push('reply-not-an-object');
    return out;
  }

  // --- headline ------------------------------------------------------------
  if ('headline' in parsed) {
    const h = asTrimmedString(parsed.headline);
    if (h === null) {
      rejected.push('headline-not-a-string');
    } else if (h.length === 0) {
      rejected.push('headline-empty');
    } else if (h.length > MAX_HEADLINE_CHARS) {
      rejected.push('headline-too-long');
    } else if (/[\r\n]/.test(h)) {
      // A headline is one line. A block of text arriving here is the shape a
      // spoofed masthead takes.
      rejected.push('headline-multiline');
    } else {
      out.headline = h;
    }
  }

  // --- summary -------------------------------------------------------------
  if ('summary' in parsed) {
    const s = asTrimmedString(parsed.summary);
    if (s === null) {
      rejected.push('summary-not-a-string');
    } else if (s.length === 0) {
      rejected.push('summary-empty');
    } else if (s.length > MAX_SUMMARY_CHARS) {
      rejected.push('summary-too-long');
    } else {
      out.summary = s;
    }
  }

  // --- tag -----------------------------------------------------------------
  if ('tag' in parsed) {
    const t = asTrimmedString(parsed.tag);
    if (t === null) {
      rejected.push('tag-not-a-string');
    } else if (!KNOWN_TAGS.has(t.toUpperCase())) {
      // The vocabulary is finite and known, so this one closes completely.
      rejected.push('tag-unknown');
    } else {
      out.tag = t.toUpperCase();
    }
  }

  // --- relevanceScore ------------------------------------------------------
  if ('relevanceScore' in parsed) {
    const raw = parsed.relevanceScore;
    const n = typeof raw === 'number' ? raw : parseFloat(raw);
    if (!Number.isFinite(n)) {
      rejected.push('score-not-a-number');
    } else if (n < MIN_SCORE || n > MAX_SCORE) {
      rejected.push('score-out-of-range');
    } else {
      out.relevanceScore = n;
    }
  }

  // --- provenance, when the caller supplies the means to check it ----------
  // The faithfulness rule from the case rubric, as far as it can be enforced
  // without a second model call.
  if (out.headline && opts.sourceText && typeof opts.overlapFn === 'function') {
    const min = typeof opts.minOverlap === 'number' ? opts.minOverlap : MIN_SOURCE_OVERLAP;
    let overlap = 1;
    try {
      overlap = opts.overlapFn(out.headline, opts.sourceText);
    } catch {
      overlap = 1; // a broken comparison must not reject good content
    }
    if (Number.isFinite(overlap) && overlap < min) {
      rejected.push('headline-unrelated-to-source');
      out.headline = null;
    }
  }

  return out;
}
