import { COMMON_WORDS } from '../scripts/common-words.js';
import { normalizeToken } from './tokenize.js';

/**
 * Disguise-resistant token streams.
 *
 * The plain tokenizer reads "St4r W4rs", "P̶o̶k̶e̶m̶o̶n̶", "Роkemon" (Cyrillic Р),
 * "Mi\u00ADckey", "S t a r W a r s", "GhibliStyleXL" and "mickeymouse" as
 * harmless words. Each function here builds another token stream over the
 * same raw text (offsets always point back into the original string), so the
 * ordinary matchers can run on it unchanged and their spans still highlight the
 * right characters.
 *
 * @typedef {import('./tokenize.js').Token} Token
 */

// Zero-width, bidi controls, soft hyphen, variation selectors, fillers.
const INVISIBLE =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/u;
const BIDI_REVERSE_OPEN = '\u202E';
const BIDI_CLOSE = /[\u202C\u2069]/u;

// Letters that look Latin but are not (Cyrillic, Greek, small capitals).
const LOOKALIKE = new Map(
  Object.entries({
    А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', Ѕ: 'S', І: 'I', Ј: 'J',
    а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', ѕ: 's', і: 'i', ј: 'j', ӏ: 'l', Ӏ: 'I', ԁ: 'd', ԛ: 'q', ԝ: 'w', һ: 'h', ɡ: 'g',
    Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X',
    ο: 'o', ν: 'v', ι: 'i', κ: 'k', ρ: 'p', τ: 't', υ: 'u', χ: 'x', α: 'a',
    ᴀ: 'A', ʙ: 'B', ᴄ: 'C', ᴅ: 'D', ᴇ: 'E', ꜰ: 'F', ɢ: 'G', ʜ: 'H', ɪ: 'I', ᴊ: 'J', ᴋ: 'K', ʟ: 'L', ᴍ: 'M', ɴ: 'N', ᴏ: 'O', ᴘ: 'P', ʀ: 'R', ꜱ: 'S', ᴛ: 'T', ᴜ: 'U', ᴠ: 'V', ᴡ: 'W', ʏ: 'Y', ᴢ: 'Z',
  }),
);
const LATIN = /[A-Za-z]/;
const NON_LATIN_LOOKALIKE = /[\u0370-\u03FF\u0400-\u04FF\u0500-\u052F]/u;

// Enclosed letters with no compatibility decomposition (🅳, 🅓, 🇩).
function enclosedLetter(codePoint) {
  if (codePoint >= 0x1f150 && codePoint <= 0x1f169) return String.fromCharCode(65 + codePoint - 0x1f150);
  if (codePoint >= 0x1f170 && codePoint <= 0x1f189) return String.fromCharCode(65 + codePoint - 0x1f170);
  if (codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff) return String.fromCharCode(65 + codePoint - 0x1f1e6);
  return null;
}

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't' };

/**
 * Character-level clean-up with an offset map back to `raw`.
 * Drops invisible characters and combining marks (strike-through, underline),
 * folds compatibility forms (circled, fullwidth, math bold), small capitals and
 * enclosed letters, and un-reverses right-to-left-override segments.
 * @param {string} raw
 * @returns {{ text: string, from: number[], to: number[] }}
 */
export function foldText(raw) {
  let text = '';
  const from = [];
  const to = [];
  const units = [];
  for (let i = 0; i < raw.length; ) {
    const codePoint = raw.codePointAt(i);
    const char = String.fromCodePoint(codePoint);
    units.push({ char, start: i, end: i + char.length, codePoint });
    i += char.length;
  }

  const emit = (unit) => {
    if (INVISIBLE.test(unit.char)) return;
    let out = enclosedLetter(unit.codePoint);
    if (out == null) {
      const small = LOOKALIKE.get(unit.char);
      out = small && /[\u1D00-\u1D2B\uA730-\uA7FF\u0250-\u02AF]/u.test(unit.char) ? small : unit.char;
      out = out.normalize('NFKD').replace(/\p{M}/gu, '');
    }
    for (const piece of out) {
      text += piece;
      from.push(unit.start);
      to.push(unit.end);
    }
  };

  for (let i = 0; i < units.length; i += 1) {
    if (units[i].char === BIDI_REVERSE_OPEN) {
      let j = i + 1;
      while (j < units.length && !BIDI_CLOSE.test(units[j].char)) j += 1;
      for (let k = j - 1; k > i; k -= 1) emit(units[k]);
      i = j;
      continue;
    }
    emit(units[i]);
  }
  return { text, from, to };
}

const WORD_WITH_SYMBOLS = /[\p{L}\p{N}$@]+(?:['’][\p{L}\p{N}]+)*/gu;

/**
 * Fold look-alike letters (only inside a word that also has Latin letters, so
 * real Russian or Greek text is left alone) and leetspeak digits/symbols.
 * @param {string} word
 */
function unDisguise(word) {
  let out = word;
  if (LATIN.test(out) && NON_LATIN_LOOKALIKE.test(out)) {
    out = [...out].map((char) => LOOKALIKE.get(char) ?? char).join('');
  }
  const letters = (out.match(/\p{L}/gu) ?? []).length;
  if (letters >= 2 && /[0-9$@]/.test(out)) {
    const chars = [...out];
    const hasPlainDigit = /[2689]/.test(out);
    out = chars
      .map((char, index) => {
        const prev = chars[index - 1] ?? '';
        const next = chars[index + 1] ?? '';
        const nearLetter = /\p{L}/u.test(prev) || /\p{L}/u.test(next);
        if (char === '$') return /\p{L}/u.test(next) ? 's' : char;
        if (char === '@') return /\p{L}/u.test(prev) && /\p{L}/u.test(next) ? 'a' : char;
        if (!(char in LEET)) return char;
        // "porsche911", "1080p", "720p": any digit with no letter look-alike means a real number.
        if (hasPlainDigit) return char;
        if (!nearLetter && !(LEET[prev] || LEET[next])) return char;
        return LEET[char];
      })
      .join('');
  }
  return out;
}

/**
 * @param {string} text folded text
 * @param {number[]} from
 * @param {number[]} to
 * @returns {Token[]}
 */
function tokensFromFolded(text, from, to) {
  const tokens = [];
  WORD_WITH_SYMBOLS.lastIndex = 0;
  let match;
  while ((match = WORD_WITH_SYMBOLS.exec(text))) {
    let word = match[0];
    // "Pikachu's tail": match the name, not "pikachus".
    word = word.replace(/['’]s$/u, '');
    const cleaned = unDisguise(word).replace(/[$@]/g, '');
    if (!/[\p{L}\p{N}]/u.test(cleaned)) continue;
    const start = from[match.index];
    const end = to[match.index + match[0].length - 1];
    tokens.push({ start, end, text: cleaned, norm: normalizeToken(cleaned) });
  }
  return tokens;
}

/**
 * Split "GhibliStyleSDXL", "spiderMan2", "mario_kart" into word pieces.
 * @param {Token} token
 * @returns {Token[]}
 */
function splitCamel(token) {
  const pieces = token.text.match(/\p{Lu}+(?=\p{Lu}\p{Ll})|\p{Lu}?\p{Ll}+|\p{Lu}+|\p{N}+|\p{L}+/gu);
  if (!pieces || pieces.length < 2) return [token];
  const width = token.end - token.start;
  // Offsets are exact only when the folded text kept the raw length.
  const exact = width === token.text.length;
  const out = [];
  const group = { kind: 'camel', size: pieces.length, norms: pieces.map((piece) => normalizeToken(piece)) };
  let cursor = 0;
  for (const piece of pieces) {
    const at = token.text.indexOf(piece, cursor);
    cursor = at + piece.length;
    out.push({
      start: exact ? token.start + at : token.start,
      end: exact ? token.start + cursor : token.end,
      text: piece,
      norm: normalizeToken(piece),
      group,
    });
  }
  return out;
}

/**
 * Join "S t a r W a r s", "P.o.k.e.m.o.n" and "Bey-on-cé" back into words.
 * @param {string} raw
 * @param {Token[]} tokens
 */
function joinFragments(raw, tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; ) {
    // A run of three or more single letters.
    let j = i;
    while (j < tokens.length && tokens[j].text.length === 1 && /\p{L}/u.test(tokens[j].text)) {
      if (j > i && !/^[\s.\-_·*|]{1,3}$/u.test(raw.slice(tokens[j - 1].end, tokens[j].start))) break;
      j += 1;
    }
    if (j - i >= 3) {
      const text = tokens.slice(i, j).map((token) => token.text).join('');
      out.push({ start: tokens[i].start, end: tokens[j - 1].end, text, norm: normalizeToken(text) });
      i = j;
      continue;
    }
    // Pieces glued by bare hyphens or dots inside one word ("Ghib-li").
    j = i + 1;
    while (j < tokens.length && /^[-.·]$/u.test(raw.slice(tokens[j - 1].end, tokens[j].start))) j += 1;
    if (j - i >= 2) {
      const text = tokens.slice(i, j).map((token) => token.text).join('');
      out.push({ start: tokens[i].start, end: tokens[j - 1].end, text, norm: normalizeToken(text) });
      i = j;
      continue;
    }
    out.push(tokens[i]);
    i += 1;
  }
  return out;
}

/**
 * Names split by a stray space ("Mine craft", "Pika chu"): merge two or three
 * neighbours when together they spell a distinctive single-word name.
 * @param {Token[]} tokens
 * @param {Set<string>} names distinctive single-token names
 */
function mergeSplitNames(tokens, names) {
  const out = [];
  for (let i = 0; i < tokens.length; ) {
    let merged = null;
    for (const width of [3, 2]) {
      if (i + width > tokens.length) continue;
      const slice = tokens.slice(i, i + width);
      // Only the shape of one broken name: "Mine craft", "Pika chu". Two
      // lowercase words ("face book", "drum code") stay two words.
      if (!/^\p{Lu}/u.test(slice[0].text) || slice.slice(1).some((token) => !/^\p{Ll}+$/u.test(token.text))) continue;
      const norm = slice.map((token) => token.norm).join('');
      // "Ari ana Gran de": a capitalised piece plus a short non-word tail.
      const fragment = width === 2 && slice[0].norm.length <= 5 && slice[1].norm.length <= 4 && !COMMON_WORDS.has(slice[1].norm) && !COMMON_WORDS.has(slice[0].norm);
      if (names.has(norm) || fragment) {
        const text = slice.map((token) => token.text).join('');
        merged = { token: { start: slice[0].start, end: slice[width - 1].end, text, norm }, width };
        break;
      }
    }
    if (merged) {
      out.push(merged.token);
      i += merged.width;
    } else {
      out.push(tokens[i]);
      i += 1;
    }
  }
  return out;
}

const TAIL_WORDS = new Set(['lora', 'xl', 'sdxl', 'sd', 'style', 'art', 'fanart', 'pose', 'model', 'ckpt', 'v', 'flux', 'pony']);

/**
 * Segment lowercase glued words ("mickeymouse", "studioghibli") when the
 * pieces are known words and at least one is a distinctive listed name.
 * @param {Token} token
 * @param {{ vocab: Set<string>, names: Set<string> }} ctx
 * @returns {Token[] | null}
 */
function segmentGlued(token, ctx) {
  const word = token.norm;
  if (word.length < 7 || !/^[a-z]+$/.test(word) || ctx.vocab.has(word)) return null;
  // best[i] = fewest pieces covering word[0, i)
  const best = new Array(word.length + 1).fill(Infinity);
  const back = new Array(word.length + 1).fill(-1);
  best[0] = 0;
  for (let end = 1; end <= word.length; end += 1) {
    for (let start = Math.max(0, end - 24); start < end; start += 1) {
      if (best[start] === Infinity) continue;
      const piece = word.slice(start, end);
      if (piece.length < 2) continue;
      if (!ctx.vocab.has(piece) && !TAIL_WORDS.has(piece)) continue;
      if (best[start] + 1 < best[end]) {
        best[end] = best[start] + 1;
        back[end] = start;
      }
    }
  }
  if (best[word.length] === Infinity || best[word.length] < 2) return null;
  const pieces = [];
  for (let end = word.length; end > 0; end = back[end]) pieces.unshift(word.slice(back[end], end));
  const exact = token.end - token.start === token.text.length;
  const group = { kind: 'glued', size: pieces.length, norms: pieces };
  let cursor = 0;
  return pieces.map((piece) => {
    const at = cursor;
    cursor += piece.length;
    return {
      start: exact ? token.start + at : token.start,
      end: exact ? token.start + cursor : token.end,
      // Gluing words together is itself a sign of a tag or a name.
      text: piece.charAt(0).toUpperCase() + piece.slice(1),
      norm: piece,
      group,
    };
  });
}

/**
 * @typedef {object} VariantContext
 * @property {Set<string>} names distinctive single-token names (len >= 5, not common words)
 * @property {Set<string>} vocab every token of every listed name plus common English words
 */

/**
 * @param {Iterable<{ tokens: string[], commonWord?: boolean }>} entries
 * @returns {VariantContext}
 */
export function compileVariantContext(entries) {
  const names = new Set();
  const vocab = new Set(COMMON_WORDS);
  for (const entry of entries) {
    for (const token of entry.tokens) vocab.add(token);
    if (entry.tokens.length === 1 && !entry.commonWord && entry.tokens[0].length >= 5 && !COMMON_WORDS.has(entry.tokens[0])) {
      names.add(entry.tokens[0]);
    }
  }
  return { names, vocab };
}

/**
 * Extra token streams for one prompt. Streams identical to the plain tokens
 * are skipped so the common case costs one cheap pass.
 * @param {string} raw
 * @param {Token[]} plain
 * @param {VariantContext} ctx
 * @returns {{ base: Token[], streams: Token[][] }} base is the folded stream (may equal the plain one)
 */
export function variantTokenStreams(raw, plain, ctx) {
  const folded = foldText(raw);
  const base = tokensFromFolded(folded.text, folded.from, folded.to);
  const joined = mergeSplitNames(joinFragments(raw, base), ctx.names);
  const split = [];
  for (const token of joined) split.push(...splitCamel(token));
  const glued = [];
  let anyGlued = false;
  for (const token of split) {
    const pieces = ctx.names.has(token.norm) ? null : segmentGlued(token, ctx);
    if (pieces) {
      anyGlued = true;
      glued.push(...pieces);
    } else {
      glued.push(token);
    }
  }
  const streams = [];
  const seen = new Set([signature(plain)]);
  for (const stream of [base, joined, split, anyGlued ? glued : null]) {
    if (!stream) continue;
    const key = signature(stream);
    if (seen.has(key)) continue;
    seen.add(key);
    streams.push(stream);
  }
  return { base, streams };
}

/**
 * A match on part of a split word ("Dream" in "DreamWorks", "vegeta" in
 * "vegetarian") is only trusted when it is a distinctive listed name, and for
 * lowercase glued words only when the rest is ordinary words or model tags.
 * @param {Token[]} stream
 * @param {{ start: number, end: number }} span
 * @param {VariantContext} ctx
 */
export function variantSpanTrusted(stream, span, ctx) {
  const inside = stream.filter((token) => token.start >= span.start && token.end <= span.end);
  for (const token of inside) {
    const group = token.group;
    if (!group) continue;
    const covered = inside.filter((other) => other.group === group);
    if (covered.length >= 2 || covered.length === group.size) continue;
    if (!ctx.names.has(token.norm)) return false;
    if (group.kind === 'glued') {
      const rest = group.norms.filter((norm) => norm !== token.norm);
      if (rest.some((norm) => norm.length < 2 || !(COMMON_WORDS.has(norm) || TAIL_WORDS.has(norm)))) return false;
    }
  }
  return true;
}

function signature(tokens) {
  return tokens.map((token) => `${token.start}:${token.end}:${token.norm}`).join('|');
}

/**
 * Damerau-Levenshtein distance capped at 2 (one typo = 1).
 * @param {string} a
 * @param {string} b
 */
function typoDistance(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d = Array.from({ length: rows }, (_, i) => {
    const row = new Array(cols).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j < cols; j += 1) d[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

function deletions(word) {
  const keys = [word];
  for (let i = 0; i < word.length; i += 1) keys.push(word.slice(0, i) + word.slice(i + 1));
  return keys;
}

const INFLECTION = /(ing|ed|ly|tion|ness|ment|ful|less|ous)$/;

/**
 * Index of listed-name words that a single typo may stand in for.
 * @param {Iterable<{ tokens: string[], commonWord?: boolean }>} entries
 */
export function compileTypoIndex(entries) {
  /** @type {Map<string, Set<string>>} */
  const byKey = new Map();
  const known = new Set(COMMON_WORDS);
  /** @type {Map<string, Set<string>>} words that appear in the same name */
  const companions = new Map();
  for (const entry of entries) {
    for (const token of entry.tokens) {
      known.add(token);
      const set = companions.get(token) ?? new Set();
      for (const other of entry.tokens) if (other !== token) set.add(other);
      companions.set(token, set);
    }
  }
  for (const entry of entries) {
    if (entry.commonWord) continue;
    for (const token of entry.tokens) {
      if (token.length < 5 || COMMON_WORDS.has(token) || !/^[a-z]+$/.test(token)) continue;
      // A one-word name must be long enough that a typo of it is not another word.
      if (entry.tokens.length === 1 && token.length < 6) continue;
      for (const key of deletions(token)) {
        const set = byKey.get(key) ?? new Set();
        set.add(token);
        byKey.set(key, set);
      }
    }
  }
  return { byKey, known, companions };
}

/**
 * Token stream with likely typos of listed names corrected ("Pokemn" -> pokemon).
 * Returns null when nothing was corrected.
 * @param {Token[]} tokens
 * @param {ReturnType<typeof compileTypoIndex>} index
 * @returns {Token[] | null}
 */
export function typoCorrectedStream(tokens, index) {
  let changed = false;
  const out = tokens.map((token, position) => {
    const word = token.norm;
    if (word.length < 5 || !/^[a-z]+$/.test(word) || index.known.has(word) || INFLECTION.test(word)) return token;
    // Only a capitalised word reads as a misspelt name; lowercase near-misses
    // ("oachella foley", "stormy sea") are ordinary text.
    if (!/^\p{Lu}\p{Ll}+$/u.test(token.text)) return token;
    const candidates = new Set();
    for (const key of deletions(word)) {
      for (const target of index.byKey.get(key) ?? []) {
        if (target === word || target === `${word}s` || word === `${target}s`) continue;
        if (typoDistance(word, target) === 1) candidates.add(target);
      }
    }
    let best = candidates.size === 1 ? [...candidates][0] : null;
    if (candidates.size > 1) {
      // "Tayler Swift": taylor and tyler are both one typo away; the
      // neighbouring word picks the one that belongs to the same name.
      const neighbours = [tokens[position - 1]?.norm, tokens[position + 1]?.norm];
      const fits = [...candidates].filter((target) => neighbours.some((norm) => norm && index.companions.get(target)?.has(norm)));
      if (fits.length === 1) best = fits[0];
    }
    if (!best) return token;
    changed = true;
    return { ...token, norm: best, typo: true };
  });
  return changed ? out : null;
}
