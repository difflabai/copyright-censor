import { DEFAULT_ALLOWLIST } from './allowlist.js';
import { findCatalogSpans } from './automaton.js';
import {
  asBlocklistObject,
  defaultBlocklist,
  emptyBlocklist,
  flattenBlocklist,
  mediaApplies,
  mergeBlocklists,
} from './blocklist.js';
import { shippedCatalog } from './catalog.js';
import { findAiCoverArtistSpans, findHeuristicSpans } from './heuristics.js';
import { compileAllowSet, compileMatcher, mergeSpans } from './matcher.js';
import { tokenize } from './tokenize.js';
import {
  compileTypoIndex,
  compileVariantContext,
  typoCorrectedStream,
  variantSpanTrusted,
  variantTokenStreams,
} from './variants.js';
import { VERDICTS, worstVerdict } from './verdicts.js';

export { defaultBlocklist, mergeBlocklists, emptyBlocklist };

/**
 * @typedef {import('./verdicts.js').Verdict} Verdict
 * @typedef {import('./heuristics.js').Span} Span
 * @typedef {object} CheckResult
 * @property {Verdict} verdict
 * @property {Span[]} spans
 * @property {string[]} reasons
 * @typedef {object} PairResult
 * @property {Verdict} verdict
 * @property {CheckResult} positive
 * @property {CheckResult} negative
 * @property {string[]} reasons
 * @property {Array<Span & { field: 'positive' | 'negative' }>} spans
 */

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function emptyResult() {
  return { verdict: VERDICTS.ALLOW, spans: [], reasons: [] };
}

/**
 * Compile a reusable censor. Prefer this in a keystroke loop when you pass
 * a custom blocklist so the matcher is not rebuilt on every call.
 * @param {object} [options]
 * @param {unknown} [options.blocklist]
 * @param {boolean} [options.replaceBlocklist]
 * @param {unknown[]} [options.extraTerms]
 * @param {'music' | 'image' | 'video' | 'all'} [options.media]
 * @param {string[]} [options.allowlist]
 */
const MEDIA_KINDS = new Set(['music', 'image', 'video', 'all']);

export function createCensor(options = {}) {
  const media = options.media ?? 'all';
  if (!MEDIA_KINDS.has(media)) {
    // An unknown scope used to drop every media-scoped entry silently (fail open).
    throw new TypeError(`copyright-censor: unknown media '${String(media)}' (expected music, image, video or all)`);
  }
  const useCatalog = !options.replaceBlocklist && !options.replaceCatalog;
  const catalog = options.catalog ?? (useCatalog ? shippedCatalog : null);
  const base = options.replaceBlocklist ? emptyBlocklist() : defaultBlocklist;
  let merged = options.blocklist
    ? options.replaceBlocklist
      ? asBlocklistObject(options.blocklist)
      : mergeBlocklists(base, options.blocklist)
    : asBlocklistObject(base);

  if (Array.isArray(options.extraTerms) && options.extraTerms.length > 0) {
    merged = mergeBlocklists(merged, { entries: options.extraTerms });
  }

  const entries = flattenBlocklist(merged).filter((entry) => mediaApplies(entry.media, media));
  const matcher = compileMatcher(entries);
  const allowSet = compileAllowSet([
    ...DEFAULT_ALLOWLIST,
    ...(Array.isArray(options.allowlist) ? options.allowlist : []),
  ]);
  const commonPhrases = new Set(
    entries.filter((entry) => entry.commonWord).map((entry) => entry.tokens.join(' ')),
  );
  const artistPhrases = entries.filter((entry) => entry.kind === 'artist').map((entry) => entry.tokens);
  const variantContext = options.variants === false ? null : compileVariantContext(entries);
  const variantCatalog = options.variantCatalog === true;
  // Only for the shipped catalog: a caller's own catalog keeps the old rules.
  const strictCatalog = options.strictCatalog ?? !options.catalog;
  const typoIndex = options.typos === false || !variantContext ? null : compileTypoIndex(entries);

  /**
   * Disguised spellings: run the same matchers over folded / split / joined
   * token streams of the same text (see variants.js).
   * @param {string} raw
   * @param {import('./tokenize.js').Token[]} tokens
   */
  function findVariantSpans(raw, tokens) {
    const out = [];
    const { base: folded, streams } = variantTokenStreams(raw, tokens, variantContext);
    if (typoIndex) {
      for (const base of [tokens, folded]) {
        const corrected = base && typoCorrectedStream(base, typoIndex);
        if (!corrected) continue;
        for (const span of matcher.find(raw, corrected, allowSet)) {
          if (!corrected.some((token) => token.typo && token.start >= span.start && token.end <= span.end)) continue;
          // A typo is a guess, so it asks for a look rather than blocking.
          out.push({ ...span, verdict: span.verdict === 'block' ? 'review' : span.verdict, reason: 'possible misspelling of a listed name' });
        }
      }
    }
    for (const stream of streams) {
      const found = matcher.find(raw, stream, allowSet);
      if (catalog && variantCatalog) found.push(...findCatalogSpans(catalog, raw, stream, allowSet, commonPhrases, strictCatalog));
      for (const span of found) {
        if (variantSpanTrusted(stream, span, variantContext)) out.push(span);
      }
    }
    return out;
  }

  /**
   * @param {unknown} text
   * @returns {CheckResult}
   */
  function check(text) {
    if (text != null && typeof text !== 'string') {
      // String({prompt: 'Star Wars'}) is "[object Object]", which allowed anything (fail open).
      throw new TypeError('copyright-censor: check() expects a string');
    }
    const raw = text ?? '';
    if (!raw.trim()) return emptyResult();

    const tokens = tokenize(raw);
    const catalogSpans = catalog ? findCatalogSpans(catalog, raw, tokens, allowSet, commonPhrases, strictCatalog) : [];
    const listSpans = matcher.find(raw, tokens, allowSet);
    const heuristicSpans = findHeuristicSpans(raw);
    const aiCoverSpans = findAiCoverArtistSpans(raw, tokens, artistPhrases);
    const variantSpans = variantContext ? findVariantSpans(raw, tokens) : [];
    const spans = mergeSpans([...catalogSpans, ...listSpans, ...heuristicSpans, ...aiCoverSpans, ...variantSpans]).map((span) => ({
      ...span,
      text: raw.slice(span.start, span.end),
    }));
    const verdict = spans.reduce((current, span) => worstVerdict(current, span.verdict), VERDICTS.ALLOW);
    return {
      verdict,
      spans,
      reasons: unique(spans.map((span) => span.reason)),
    };
  }

  /**
   * @param {{ positive?: unknown, negative?: unknown }} pair
   * @returns {PairResult}
   */
  function checkPair(pair = {}) {
    if (pair === null || typeof pair !== 'object') {
      throw new TypeError('copyright-censor: checkPair() expects { positive, negative }');
    }
    const positive = check(pair.positive);
    const negative = check(pair.negative);
    return {
      verdict: worstVerdict(positive.verdict, negative.verdict),
      positive,
      negative,
      reasons: unique([...positive.reasons, ...negative.reasons]),
      spans: [
        ...positive.spans.map((span) => ({ ...span, field: 'positive' })),
        ...negative.spans.map((span) => ({ ...span, field: 'negative' })),
      ],
    };
  }

  return {
    check,
    checkPair,
    blocklist: merged,
    entries,
    catalogStats: catalog?.stats ?? null,
  };
}

let defaultCensor = null;

function defaultInstance() {
  defaultCensor ??= createCensor();
  return defaultCensor;
}

function hasCustomData(options) {
  if (!options) return false;
  return Boolean(
    options.blocklist ||
      options.replaceBlocklist ||
      options.replaceCatalog ||
      options.extraTerms ||
      options.allowlist ||
      options.catalog ||
      options.strictCatalog === false ||
      options.variants === false ||
      options.typos === false ||
      (options.media && options.media !== 'all'),
  );
}

/**
 * @param {unknown} text
 * @param {Parameters<typeof createCensor>[0]} [options]
 * @returns {CheckResult}
 */
export function check(text, options) {
  if (hasCustomData(options)) return createCensor(options).check(text);
  return defaultInstance().check(text);
}

/**
 * @param {{ positive?: unknown, negative?: unknown }} pair
 * @param {Parameters<typeof createCensor>[0]} [options]
 * @returns {PairResult}
 */
export function checkPair(pair, options) {
  if (hasCustomData(options)) return createCensor(options).checkPair(pair);
  return defaultInstance().checkPair(pair);
}
