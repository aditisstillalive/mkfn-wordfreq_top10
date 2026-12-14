// Top-10 word frequency counter (make.fun "Fastest Top-10 Word Frequency Sprint in Node").
// Reads the one <id>.in in $MAKEFUN_INPUT_DIR (else /input), writes <id>.out to $MAKEFUN_OUTPUT_DIR (else /output).
//
// A word is a maximal run of the bytes a..z; any other byte separates words. The text is read into one Buffer
// with a separator byte after it and scanned byte by byte; no regular expression, and no string for any word but
// the ten printed. Counts are exact: every distinct word has a record of four int32s (key, second key, count, first
// offset) in one Int32Array, found through an open-addressing table of record ids kept at most half full. The key
// folds in a word's letters 5 bits each, rotating by 5 bits a letter; the second key holds the last six letters
// as they are. For a word of up to 12 letters the two are the word exactly: the letters before the last six land
// in the key at bits 30-2, 3-7, 8-12, 13-17, 18-22 and 23-27, which do not overlap, and a letter is never 0, so
// both keys equal means the same word. A longer word is put aside and counted after the text, its second key
// marked with bit 30 and matched byte by byte. A word ends at its first non-letter, so no length is kept. The best
// ten go count first, then ascending byte order, a word that begins another first; only the words that reach the
// tenth-highest count are compared byte by byte.
//
// V8 cost shapes the code: the hot functions take everything they use as arguments (no module-level state) and
// run on small pieces, so V8 optimises each one once, between calls, instead of also replacing a running loop;
// rare paths are run once on a tiny text first, so the optimised code has type feedback for them and never falls
// back; and long words and the byte compare stay out of count, so it compiles small and fast.
import { closeSync, fstatSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs';

const PIECE = 2048; // bytes of text per call
const RECORDS = 1024; // records per call
const GOLD = -1640531535; // 0x9e3779b1, to spread keys over the table

/** At most how many distinct words a text of `size` bytes holds: all the 1-letter words, then all the 2-letter
 *  ones and so on, each with one separator, until the bytes run out. */
function maxDistinct(size) {
  let room = size + 1, words = 0;
  for (let len = 1, kinds = 26; ; len++, kinds *= 26) {
    const fit = Math.floor(room / (len + 1));
    if (fit <= kinds) return words + fit;
    words += kinds;
    room -= kinds * (len + 1);
  }
}

/** Counts the words of up to 12 letters that start in buf[i..end) (the last may run past end), and appends the
 *  key, start and length of each longer one to longs, for countLong later. st holds [shift, words, limit, longs used].
 *  Returns where to go on: it stops early, at the end of a word, when the table reaches its limit. */
function count(buf, tab, rec, st, longs, i, end) {
  const shift = st[0], mask = tab.length - 1, limit = st[2];
  let words = st[1], nl = st[3];
  scan: while (i < end) {
    let c = buf[i];
    if ((c - 97) >>> 0 > 25) { i++; continue; }
    const s = i;
    let k = 0, a = 0;
    do {
      k = ((k << 5) | (k >>> 27)) ^ (c & 31);
      a = (a << 5) | (c & 31);
      c = buf[++i];
    } while ((c - 97) >>> 0 <= 25);
    if (i - s > 12) { longs[nl] = k; longs[nl + 1] = a; longs[nl + 2] = s; longs[nl + 3] = i - s; nl += 4; continue; }
    a &= 0x3fffffff; // the last six letters
    let j = Math.imul(k, GOLD) >>> shift;
    for (;;) {
      const id = tab[j];
      if (id === 0) {
        const p = words << 2;
        rec[p] = k; rec[p + 1] = a; rec[p + 2] = 1; rec[p + 3] = s;
        tab[j] = ++words;
        if (words >= limit) break scan;
        break;
      }
      const p = (id - 1) << 2;
      if (rec[p] === k && rec[p + 1] === a) {
        rec[p + 2]++;
        break;
      }
      j = (j + 1) & mask;
    }
  }
  st[1] = words;
  st[3] = nl;
  return i;
}

/** Counts the words of over 12 letters that longs[r..to) lists, as count does a short one, but their second key
 *  word carries bit 30, which no short word's has, and they match byte by byte. Returns where to go on: it stops
 *  early when the table reaches its limit. */
function countLong(buf, tab, rec, st, longs, r, to) {
  const shift = st[0], mask = tab.length - 1, limit = st[2];
  let words = st[1];
  next: for (; r < to && words < limit; r += 4) {
    const k = longs[r], a = (longs[r + 1] & 0x3fffffff) | 0x40000000, s = longs[r + 2], len = longs[r + 3];
    let j = Math.imul(k, GOLD) >>> shift;
    for (;;) {
      const id = tab[j];
      if (id === 0) {
        const p = words << 2;
        rec[p] = k; rec[p + 1] = a; rec[p + 2] = 1; rec[p + 3] = s;
        tab[j] = ++words;
        continue next;
      }
      const p = (id - 1) << 2;
      if (rec[p] === k && rec[p + 1] === a && same(buf, rec[p + 3], s, len)) {
        rec[p + 2]++;
        continue next;
      }
      j = (j + 1) & mask;
    }
  }
  st[1] = words;
  return r;
}

/** Runs count and countLong on a small text with tiny tables, so that their rarer paths (a taken slot, a word of
 *  over 12 letters) have type feedback before V8 optimises them: else the optimised code falls back the first time
 *  the text takes one, and is compiled again. V8 keeps feedback only from a function's 9th call, so 10 rounds. */
function warm() {
  // In a 2-slot table ef's slot is cd's, and the second long word's is the first's.
  const buf = Buffer.from('cd ef ef abcdefghijklmn abcdefghijklmp abcdefghijklmp ');
  for (let round = 0; round < 10; round++) {
    const longs = new Int32Array(12), st = new Int32Array([31, 0, 3, 0]);
    count(buf, new Int32Array(2), new Int32Array(8), st, longs, 0, buf.length - 1);
    st[1] = 0;
    countLong(buf, new Int32Array(2), new Int32Array(8), st, longs, 0, st[3]);
  }
}

/** Whether the word at a is the len-letter word at b: the same len bytes, then no letter. */
function same(buf, a, b, len) {
  for (let n = 0; n < len; n++) if (buf[a + n] !== buf[b + n]) return false;
  return (buf[a + len] - 97) >>> 0 > 25;
}

/** Puts records [0, words) into the empty table. */
function rehash(tab, rec, shift, words) {
  const mask = tab.length - 1;
  for (let id = 0; id < words; id++) {
    let j = Math.imul(rec[id << 2], GOLD) >>> shift;
    while (tab[j] !== 0) j = (j + 1) & mask;
    tab[j] = id + 1;
  }
}

/** Whether record a goes before record b: higher count, then lower bytes, a word that begins another first. */
function before(buf, rec, a, b) {
  const ca = rec[a + 2], cb = rec[b + 2];
  if (ca !== cb) return ca > cb;
  // Compare byte by byte, a word's end (its first non-letter) as 0, below every letter.
  for (let sa = rec[a + 3], sb = rec[b + 3]; ; sa++, sb++) {
    let x = buf[sa], y = buf[sb];
    if ((x - 97) >>> 0 > 25) x = 0;
    if ((y - 97) >>> 0 > 25) y = 0;
    if (x !== y) return x < y;
    if (x === 0) return false;
  }
}

/** The length of the word at s. */
function wordLength(buf, s) {
  let e = s;
  while ((buf[e] - 97) >>> 0 <= 25) e++;
  return e - s;
}

/** Merges the counts of records [from, to) into top, the ten highest counts so far (with repeats), highest first. */
function tenth(rec, top, from, to) {
  for (let id = from; id < to; id++) {
    const c = rec[(id << 2) + 2];
    if (c <= top[9]) continue;
    let q = 9;
    while (q > 0 && top[q - 1] < c) { top[q] = top[q - 1]; q--; }
    top[q] = c;
  }
}

/** Appends to cand, which holds n, the offsets of records [from, to) whose count is at least least; returns the new n. */
function pick(rec, cand, n, from, to, least) {
  for (let id = from; id < to; id++) if (rec[(id << 2) + 2] >= least) cand[n++] = id << 2;
  return n;
}

/** Puts the best ten of the n records in cand into best in order; returns how many. Only the words that reach the
 *  tenth-highest count are candidates, so this runs on a few records, not on every word. */
function select(buf, rec, best, cand, n) {
  let m = 0;
  for (let r = 0; r < n; r++) {
    const p = cand[r];
    let q;
    if (m === 10) {
      if (!before(buf, rec, p, best[9])) continue;
      q = 9;
    } else {
      q = m++;
    }
    while (q > 0 && before(buf, rec, p, best[q - 1])) { best[q] = best[q - 1]; q--; }
    best[q] = p;
  }
  return m;
}

function main() {
  const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  let name = '';
  for (const f of readdirSync(inDir)) if (f.endsWith('.in')) { name = f; break; }
  const fd = openSync(inDir + '/' + name, 'r');
  const size = fstatSync(fd).size;
  const buf = Buffer.allocUnsafe(size + 1);
  let got = 0;
  while (got < size) {
    const r = readSync(fd, buf, got, size - got, got);
    if (r <= 0) break;
    got += r;
  }
  closeSync(fd);
  buf[got] = 32; // a separator ends the last word

  // About one table slot per 16 bytes of text to start; at most half of them hold a record.
  let bits = 12;
  while (bits < 18 && (1 << bits) < (size >>> 4)) bits++;
  let tab = new Int32Array(1 << bits);
  let rec = new Int32Array(4 << (bits - 1));
  const st = new Int32Array([32 - bits, 0, 1 << (bits - 1), 0]);
  const longs = new Int32Array(4 * Math.floor(got / 14) + 4); // a word of over 12 letters takes 14 bytes at least

  // Half full: a table at least twice as big, and big enough for the distinct words seen so far projected over the
  // whole text (done is how much of it they come from), so that a text of many distinct words grows once, not over
  // and over.
  const grow = (done) => {
    const words = st[1];
    const projected = Math.min(words * (got / Math.max(done, 1)) * 1.25, maxDistinct(got));
    bits++;
    while ((1 << (bits - 1)) < projected) bits++;
    tab = new Int32Array(1 << bits);
    const grown = new Int32Array(4 << (bits - 1));
    grown.set(rec.subarray(0, words << 2));
    rec = grown;
    st[0] = 32 - bits;
    st[2] = 1 << (bits - 1);
    rehash(tab, rec, 32 - bits, words);
  };

  warm();
  for (let i = 0; i < got; ) {
    i = count(buf, tab, rec, st, longs, i, Math.min(i + PIECE, got));
    if (st[1] >= st[2]) grow(i);
  }
  for (let r = 0; r < st[3]; ) {
    r = countLong(buf, tab, rec, st, longs, r, Math.min(r + RECORDS, st[3]));
    if (st[1] >= st[2]) grow(got);
  }

  const words = st[1];
  const top = new Int32Array(10);
  for (let id = 0, step = 256; id < words; id += step, step = RECORDS) tenth(rec, top, id, Math.min(id + step, words));
  const cand = new Int32Array(words);
  let n = 0;
  for (let id = 0, step = 256; id < words; id += step, step = RECORDS) {
    n = pick(rec, cand, n, id, Math.min(id + step, words), top[9]);
  }
  const best = new Int32Array(10);
  const m = select(buf, rec, best, cand, n);
  let out = '';
  for (let r = 0; r < m; r++) {
    const p = best[r];
    const s = rec[p + 3];
    out += buf.latin1Slice(s, s + wordLength(buf, s)) + ' ' + rec[p + 2] + '\n';
  }
  writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', out);
}

main();
