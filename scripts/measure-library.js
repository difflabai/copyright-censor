#!/usr/bin/env node
// Measure false positives and false negatives on the labelled library
// (test/fixtures/library/cases.jsonl).
//
//   node scripts/measure-library.js                 table for both modes, both splits
//   node scripts/measure-library.js --json out.json machine-readable results
//   node scripts/measure-library.js --check         fail (exit 1) if any mode/split is
//                                                   worse than test/fixtures/library/baseline.json
//   node scripts/measure-library.js --misses dev    list every wrong case in a split
//   node scripts/measure-library.js --write-baseline
//
// Modes:
//   default   createCensor({ media })              curated list + 700k catalog + heuristics
//   curated   createCensor({ media, replaceCatalog: true })  curated list + heuristics
//             (what sliders.ntcai.xyz #757 runs)
//
// "Flagged" means verdict review or block. Each case is checked with the
// censor for its own media. Fix work should only look at the dev split;
// holdout numbers are reported to show the fixes generalise.
//
// Engineering measurement, not legal advice.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createCensor } from '../src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CASES = path.join(ROOT, 'test/fixtures/library/cases.jsonl');
const BASELINE = path.join(ROOT, 'test/fixtures/library/baseline.json');
const MODES = {
  default: (media) => createCensor({ media }),
  curated: (media) => createCensor({ media, replaceCatalog: true }),
};
// Allowed slack before --check fails, in percentage points.
const TOLERANCE = 0.25;

export function loadCases(file = CASES) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

export function evaluate(cases, modes = Object.keys(MODES)) {
  const results = {};
  for (const mode of modes) {
    const censors = new Map();
    const get = (media) => {
      if (!censors.has(media)) censors.set(media, MODES[mode](media));
      return censors.get(media);
    };
    const rows = cases.map((c) => {
      const r = get(c.media).check(c.text);
      const flagged = r.verdict !== 'allow';
      return { ...c, verdict: r.verdict, flagged, correct: flagged === (c.label === 'flag'), spans: r.spans };
    });
    results[mode] = rows;
  }
  return results;
}

function pct(n, d) {
  return d ? Math.round((1000 * n) / d) / 10 : null;
}

export function summarise(rows) {
  const out = {};
  for (const split of ['dev', 'holdout', 'all']) {
    const sel = rows.filter((r) => split === 'all' || r.split === split);
    const pos = sel.filter((r) => r.label === 'flag');
    const neg = sel.filter((r) => r.label === 'allow');
    const classes = {};
    for (const r of sel) {
      const c = (classes[r.class] ??= { label: r.label, n: 0, flagged: 0, blocked: 0 });
      c.n += 1;
      if (r.flagged) c.flagged += 1;
      if (r.verdict === 'block') c.blocked += 1;
    }
    for (const c of Object.values(classes)) {
      c.rate = pct(c.flagged, c.n);
    }
    out[split] = {
      positives: pos.length,
      negatives: neg.length,
      recall: pct(pos.filter((r) => r.flagged).length, pos.length),
      falseNegativeRate: pct(pos.filter((r) => !r.flagged).length, pos.length),
      falsePositiveRate: pct(neg.filter((r) => r.flagged).length, neg.length),
      falseBlockRate: pct(neg.filter((r) => r.verdict === 'block').length, neg.length),
      classes,
    };
  }
  return out;
}

function printTable(summary) {
  for (const [mode, s] of Object.entries(summary)) {
    console.log(`\n## ${mode}`);
    for (const split of ['dev', 'holdout']) {
      const t = s[split];
      console.log(
        `${split.padEnd(8)} recall ${t.recall}% (FN ${t.falseNegativeRate}%, n=${t.positives})  ` +
          `FP ${t.falsePositiveRate}% (blocked ${t.falseBlockRate}%, n=${t.negatives})`,
      );
    }
    console.log('class (all splits)                 n   flagged%  blocked');
    for (const [name, c] of Object.entries(s.all.classes).sort()) {
      const tag = c.label === 'flag' ? 'recall' : 'FP';
      console.log(`  ${name.padEnd(30)} ${String(c.n).padStart(4)}  ${String(c.rate).padStart(5)}% ${tag.padEnd(6)} ${c.blocked}`);
    }
  }
}

function main(argv) {
  const cases = loadCases();
  const results = evaluate(cases);
  const summary = Object.fromEntries(Object.entries(results).map(([m, rows]) => [m, summarise(rows)]));

  const missIdx = argv.indexOf('--misses');
  if (missIdx >= 0) {
    const split = argv[missIdx + 1] ?? 'dev';
    for (const [mode, rows] of Object.entries(results)) {
      console.log(`\n## ${mode} misses (${split})`);
      for (const r of rows.filter((x) => !x.correct && (split === 'all' || x.split === split))) {
        const spans = r.spans.map((s) => `${s.text}:${s.kind}/${s.verdict}`).join(', ');
        console.log(`${r.label === 'flag' ? 'FN' : 'FP'}\t${r.class}\t${r.id}\t${JSON.stringify(r.text)}\t${spans}`);
      }
    }
    return 0;
  }

  const jsonIdx = argv.indexOf('--json');
  if (jsonIdx >= 0) writeFileSync(argv[jsonIdx + 1], `${JSON.stringify(summary, null, 2)}\n`);

  if (argv.includes('--write-baseline')) {
    const base = {};
    for (const [mode, s] of Object.entries(summary)) {
      base[mode] = {};
      for (const split of ['dev', 'holdout']) {
        base[mode][split] = { recall: s[split].recall, falsePositiveRate: s[split].falsePositiveRate };
      }
    }
    writeFileSync(BASELINE, `${JSON.stringify(base, null, 2)}\n`);
    console.log(`wrote ${path.relative(ROOT, BASELINE)}`);
  }

  printTable(summary);

  if (argv.includes('--check')) {
    const base = JSON.parse(readFileSync(BASELINE, 'utf8'));
    const failures = [];
    for (const [mode, splits] of Object.entries(base)) {
      for (const [split, b] of Object.entries(splits)) {
        const now = summary[mode][split];
        if (now.recall < b.recall - TOLERANCE) failures.push(`${mode}/${split} recall ${now.recall}% < baseline ${b.recall}%`);
        if (now.falsePositiveRate > b.falsePositiveRate + TOLERANCE) {
          failures.push(`${mode}/${split} false positives ${now.falsePositiveRate}% > baseline ${b.falsePositiveRate}%`);
        }
      }
    }
    if (failures.length) {
      console.error(`\nLibrary check FAILED:\n  ${failures.join('\n  ')}`);
      return 1;
    }
    console.log('\nLibrary check passed: no mode or split is worse than baseline.json.');
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
