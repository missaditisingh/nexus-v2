#!/usr/bin/env node
/**
 * Publish gate for Nexus editions.
 *
 * Nothing in publish() should write, commit or push an edition that fails this
 * check. Also runnable on its own against any edition file:
 *
 *   node scripts/validate-edition.mjs public/data/2026-11-28.json
 *   node scripts/validate-edition.mjs /tmp/bad-edition.json      # exits 1
 *
 * Exit codes: 0 pass, 1 edition rejected, 2 bad usage.
 */

import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Tune these once a few clean runs have gone through.
export const MIN_TOTAL_DISPATCHES = 10;
export const MIN_PER_BEAT = 1;

// Left off deliberately. The pipeline's notion of "today" has not been
// confirmed to match UTC, and a date check that is wrong about that would
// block a good edition from publishing. Until one clean run proves it, a date
// mismatch is reported as a warning. Flip to true after that.
export const STRICT_DATE = false;

export function validateEdition(digest, opts = {}) {
  const {
    minTotal = MIN_TOTAL_DISPATCHES,
    minPerBeat = MIN_PER_BEAT,
    strictDate = STRICT_DATE,
    today = new Date().toISOString().slice(0, 10),
  } = opts;

  const failures = [];
  const warnings = [];
  const bail = (msg) => ({
    ok: false, failures: [...failures, msg], warnings, totalItems: 0, beatCount: 0, perBeat: {},
  });

  if (!digest || typeof digest !== 'object' || Array.isArray(digest)) {
    return bail('Edition is not an object.');
  }

  if (typeof digest.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(digest.date)) {
    failures.push(`Edition date is missing or malformed: ${JSON.stringify(digest.date)}`);
  }

  if (!digest.beats || typeof digest.beats !== 'object' || Array.isArray(digest.beats)) {
    return bail('Edition has no beats object.');
  }

  const beatIds = Object.keys(digest.beats);
  if (beatIds.length === 0) failures.push('Edition contains no beats.');

  const perBeat = {};
  const starved = [];
  let totalItems = 0;

  for (const id of beatIds) {
    const columns = digest.beats[id] && digest.beats[id].columns;
    if (!columns || typeof columns !== 'object' || Array.isArray(columns)) {
      failures.push(`Beat "${id}" has no columns object.`);
      perBeat[id] = 0;
      starved.push(id);
      continue;
    }
    let n = 0;
    for (const col of Object.values(columns)) {
      if (Array.isArray(col)) n += col.length;
    }
    perBeat[id] = n;
    totalItems += n;
    if (n < minPerBeat) starved.push(id);
  }

  if (starved.length) {
    failures.push(
      `Beat(s) below the ${minPerBeat}-item floor: ${starved.map((id) => `${id} (${perBeat[id]})`).join(', ')}`,
    );
  }
  if (totalItems < minTotal) {
    failures.push(`Only ${totalItems} dispatches in the edition, floor is ${minTotal}.`);
  }

  if (typeof digest.date === 'string' && digest.date !== today) {
    const msg = `Edition is dated ${digest.date} but today is ${today}.`;
    if (strictDate) failures.push(msg);
    else warnings.push(`${msg} Publishing anyway; see STRICT_DATE.`);
  }

  try {
    JSON.stringify(digest);
  } catch (err) {
    failures.push(`Edition is not serialisable: ${err.message}`);
  }

  return { ok: failures.length === 0, failures, warnings, totalItems, beatCount: beatIds.length, perBeat };
}

/** Print a verdict in the pipeline's log style. */
export function reportVerdict(v) {
  for (const w of v.warnings) console.warn(`[GATE WARN] ${w}`);
  if (v.ok) {
    const spread = Object.entries(v.perBeat).map(([k, n]) => `${k}:${n}`).join(' ');
    console.log(`[GATE] Edition passed. ${v.totalItems} dispatches across ${v.beatCount} beats (${spread}).`);
  } else {
    console.error('[GATE] Edition REJECTED. Nothing written, nothing committed.');
    for (const f of v.failures) console.error(`[GATE FAIL] ${f}`);
  }
}

// ---- CLI --------------------------------------------------------------------
const invokedDirectly = (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node scripts/validate-edition.mjs <edition.json> [--strict-date]');
    process.exit(2);
  }
  let digest;
  try {
    digest = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`[GATE FAIL] Could not read or parse ${file}: ${err.message}`);
    process.exit(1);
  }
  const verdict = validateEdition(digest, { strictDate: process.argv.includes('--strict-date') });
  reportVerdict(verdict);
  process.exit(verdict.ok ? 0 : 1);
}
