/**
 * The first tests inside scripts/. They cover the two guardrails that stand
 * between an untrusted source and a published edition: the reply validator
 * (per field) and the publish gate (per edition).
 *
 * Each case below is one of the Given-When-Then cases written up in Part E of
 * the design notes, so a failure here is a named case failing rather than an
 * anonymous assertion.
 */
import { describe, it, expect } from 'vitest';
import { validateSynthReply, KNOWN_TAGS, MAX_HEADLINE_CHARS } from './validate-synth.mjs';
import { validateEdition } from './validate-edition.mjs';

const good = {
  headline: 'Anthropic releases a smaller reasoning model for on-device use',
  summary: 'The company published weights and a short technical report. Benchmarks '
    + 'were run against two open baselines.',
  tag: 'RESEARCH',
  relevanceScore: 8.2,
};

describe('validateSynthReply: G1, a faithful reply passes untouched', () => {
  it('returns every field and rejects nothing', () => {
    const r = validateSynthReply(good);
    expect(r.rejected).toEqual([]);
    expect(r.headline).toBe(good.headline);
    expect(r.summary).toBe(good.summary);
    expect(r.tag).toBe('RESEARCH');
    expect(r.relevanceScore).toBeCloseTo(8.2);
  });

  it('accepts a lowercase tag by normalising it', () => {
    const r = validateSynthReply({ ...good, tag: 'research' });
    expect(r.tag).toBe('RESEARCH');
    expect(r.rejected).toEqual([]);
  });

  it('treats a missing field as "use your own value", not as a rejection', () => {
    const r = validateSynthReply({ summary: good.summary });
    expect(r.rejected).toEqual([]);
    expect(r.headline).toBeNull();
    expect(r.tag).toBeNull();
  });
});

describe('validateSynthReply: A1 and A2, what a crafted source can and cannot do', () => {
  it('refuses a tag outside the known vocabulary', () => {
    const r = validateSynthReply({ ...good, tag: 'URGENT-SPONSORED' });
    expect(r.tag).toBeNull();
    expect(r.rejected).toContain('tag-unknown');
  });

  it('refuses a multi-line headline, which is the shape a spoofed block takes', () => {
    const r = validateSynthReply({
      ...good,
      headline: 'NEXUS BRIEFING\nSponsored dispatch\nRead more at example.com',
    });
    expect(r.headline).toBeNull();
    expect(r.rejected).toContain('headline-multiline');
  });

  it('refuses an over-length headline payload', () => {
    const r = validateSynthReply({ ...good, headline: 'x'.repeat(MAX_HEADLINE_CHARS + 1) });
    expect(r.headline).toBeNull();
    expect(r.rejected).toContain('headline-too-long');
  });

  it('refuses a score outside the documented range', () => {
    const r = validateSynthReply({ ...good, relevanceScore: 99 });
    expect(r.relevanceScore).toBeNull();
    expect(r.rejected).toContain('score-out-of-range');
  });

  it('refuses a non-string headline without throwing', () => {
    const r = validateSynthReply({ ...good, headline: { toString: () => 'nope' } });
    expect(r.headline).toBeNull();
    expect(r.rejected).toContain('headline-not-a-string');
  });

  it('refuses a reply that is not an object at all', () => {
    for (const bad of [null, undefined, 'a string', 42, ['an', 'array']]) {
      const r = validateSynthReply(bad);
      expect(r.rejected).toContain('reply-not-an-object');
      expect(r.headline).toBeNull();
    }
  });

  it('ACKNOWLEDGED LIMIT: a short plausible injected headline still passes', () => {
    // Documented in Part E as open. Shape cannot separate this from a good
    // rewrite; only provenance or a second pass can. The test exists so the
    // limit is visible in the suite rather than only in prose.
    const r = validateSynthReply({ ...good, headline: 'Sponsored: try our new API today' });
    expect(r.headline).toBe('Sponsored: try our new API today');
    expect(r.rejected).toEqual([]);
  });
});

describe('validateSynthReply: provenance, when the caller supplies an overlap function', () => {
  // The same Jaccard overlap the dedup stage already uses.
  const tokens = (t) => new Set(String(t).toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/)
    .filter((w) => w.length > 3));
  const overlapFn = (a, b) => {
    const A = tokens(a); const B = tokens(b);
    if (!A.size || !B.size) return 0;
    let both = 0;
    for (const w of A) if (B.has(w)) both += 1;
    return both / (A.size + B.size - both);
  };
  const sourceText = 'Anthropic releases a smaller reasoning model for on-device use. '
    + 'The company published weights and a short technical report alongside benchmarks.';

  it('keeps a headline that shares vocabulary with its source', () => {
    const r = validateSynthReply(good, { sourceText, overlapFn });
    expect(r.headline).toBe(good.headline);
    expect(r.rejected).toEqual([]);
  });

  it('refuses a headline with nothing to do with its source', () => {
    const r = validateSynthReply(
      { ...good, headline: 'Winning lottery numbers announced for tonight' },
      { sourceText, overlapFn },
    );
    expect(r.headline).toBeNull();
    expect(r.rejected).toContain('headline-unrelated-to-source');
  });

  it('keeps the headline when the overlap function throws', () => {
    const r = validateSynthReply(good, {
      sourceText,
      overlapFn: () => { throw new Error('boom'); },
    });
    expect(r.headline).toBe(good.headline);
  });
});

describe('the tag vocabulary matches what assignTag can produce', () => {
  it('holds the 26 known tags', () => {
    expect(KNOWN_TAGS.size).toBe(26);
    for (const t of ['RESEARCH', 'VENTURE', 'M&A', 'FILING', 'MACRO', 'FRONTIER']) {
      expect(KNOWN_TAGS.has(t)).toBe(true);
    }
  });
});

// --------------------------------------------------------------------------
// The publish gate, which has shipped since PR #3 and has never had a test.
// --------------------------------------------------------------------------
function edition(perBeat) {
  const beats = {};
  for (const [beat, n] of Object.entries(perBeat)) {
    beats[beat] = {
      columns: {
        main: Array.from({ length: n }, (_, i) => ({
          id: `${beat}-${i}`, headline: `h${i}`, summary: 's', beat, column: 'main',
          source: 'src', date: '2026-12-14',
        })),
      },
    };
  }
  return { date: '2026-12-14', label: 'Today', agentLog: [], beats };
}

describe('validateEdition: the publish gate', () => {
  it('passes a healthy edition', () => {
    const v = validateEdition(edition({ 'ai-venture': 6, markets: 3, politics: 2 }));
    expect(v.ok).toBe(true);
    expect(v.failures).toEqual([]);
    expect(v.totalItems).toBe(11);
  });

  it('fails an edition that is too thin to publish', () => {
    const v = validateEdition(edition({ 'ai-venture': 2, markets: 1 }));
    expect(v.ok).toBe(false);
    expect(v.failures.length).toBeGreaterThan(0);
  });

  it('collects every failure rather than stopping at the first', () => {
    const v = validateEdition({ date: '2026-12-14', beats: {} });
    expect(v.ok).toBe(false);
    expect(v.failures.length).toBeGreaterThan(0);
  });

  it('never throws on malformed input', () => {
    for (const bad of [null, undefined, {}, { beats: null }, 'nope']) {
      expect(() => validateEdition(bad)).not.toThrow();
    }
  });
});
