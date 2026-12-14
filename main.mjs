// Top-10 word frequency counter (make.fun "Fastest Top-10 Word Frequency Sprint in Node").
// Reads the one <id>.in in $MAKEFUN_INPUT_DIR (else /input), writes <id>.out to $MAKEFUN_OUTPUT_DIR (else /output).
//
// A word is a maximal run of the bytes a..z; any other byte separates words. The text is read into one Buffer
// with a separator byte after it and scanned byte by byte; no regular expression, and no string for any word but
// the ten printed. Counts are exact: every distinct word has a record of four int32s (key, count, first offset,
// length) in one Int32Array, found through an open-addressing table of record ids kept at most half full. The key
// packs a word's letters 5 bits each, rotating once it is full, so a word of up to 6 letters is its key and
// length exactly; a longer one also matches byte by byte, so words with equal keys never merge. The best ten go
// count first, then ascending byte order, a word that begins another first.
//
// The hot functions take everything they use as arguments (no module-level state) and run on 32 KiB pieces, so V8
// optimises them between calls instead of replacing a running loop.
import { closeSync, fstatSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs';

const PIECE = 32768; // bytes of text, or records, per call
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

/** Counts the words that start in buf[i..end) (the last may run past end). st holds [shift, words, limit, -].
 *  Returns where to go on, or its complement when the table reached its limit and must grow first. */
function count(buf, tab, rec, st, i, end) {
  const shift = st[0], mask = tab.length - 1, limit = st[2];
  let words = st[1];
  while (i < end) {
    let c = buf[i];
    if ((c - 97) >>> 0 > 25) { i++; continue; }
    const s = i;
    let k = 0;
    do {
      k = ((k << 5) | (k >>> 27)) ^ (c & 31);
      c = buf[++i];
    } while ((c - 97) >>> 0 <= 25);
    const len = i - s;
    let j = Math.imul(k, GOLD) >>> shift;
    for (;;) {
      const id = tab[j];
      if (id === 0) {
        const p = words << 2;
        rec[p] = k; rec[p + 1] = 1; rec[p + 2] = s; rec[p + 3] = len;
        tab[j] = ++words;
        if (words >= limit) { st[1] = words; return ~i; }
        break;
      }
      const p = (id - 1) << 2;
      if (rec[p] === k && rec[p + 3] === len && (len <= 6 || same(buf, rec[p + 2], s, len))) {
        rec[p + 1]++;
        break;
      }
      j = (j + 1) & mask;
    }
  }
  st[1] = words;
  return i;
}

/** Whether the len bytes at a and at b are equal. */
function same(buf, a, b, len) {
  for (let n = 0; n < len; n++) if (buf[a + n] !== buf[b + n]) return false;
  return true;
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
  const ca = rec[a + 1], cb = rec[b + 1];
  if (ca !== cb) return ca > cb;
  const sa = rec[a + 2], la = rec[a + 3], sb = rec[b + 2], lb = rec[b + 3];
  const n = la < lb ? la : lb;
  for (let q = 0; q < n; q++) {
    const x = buf[sa + q], y = buf[sb + q];
    if (x !== y) return x < y;
  }
  return la < lb;
}

/** Merges records [from, to) into best, the record offsets of the best ten so far in order; st[3] is how many. */
function select(buf, rec, best, st, from, to) {
  let m = st[3];
  for (let id = from; id < to; id++) {
    const p = id << 2;
    let q;
    if (m === 10) {
      if (rec[p + 1] < rec[best[9] + 1] || !before(buf, rec, p, best[9])) continue;
      q = 9;
    } else {
      q = m++;
    }
    while (q > 0 && before(buf, rec, p, best[q - 1])) { best[q] = best[q - 1]; q--; }
    best[q] = p;
  }
  st[3] = m;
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
  while (bits < 17 && (1 << bits) < (size >>> 4)) bits++;
  let tab = new Int32Array(1 << bits);
  let rec = new Int32Array(4 << (bits - 1));
  const st = new Int32Array([32 - bits, 0, 1 << (bits - 1), 0]);
  for (let i = 0; i < got; ) {
    i = count(buf, tab, rec, st, i, Math.min(i + PIECE, got));
    if (i < 0) {
      // Half full: a table at least twice as big, and big enough for the distinct words seen so far projected
      // over the whole text, so that a text of many distinct words grows once, not over and over.
      i = ~i;
      const words = st[1];
      const projected = Math.min(words * (got / Math.max(i, 1)) * 1.25, maxDistinct(got));
      bits++;
      while ((1 << (bits - 1)) < projected) bits++;
      tab = new Int32Array(1 << bits);
      const grown = new Int32Array(4 << (bits - 1));
      grown.set(rec.subarray(0, words << 2));
      rec = grown;
      st[0] = 32 - bits;
      st[2] = 1 << (bits - 1);
      rehash(tab, rec, 32 - bits, words);
    }
  }

  const words = st[1];
  const best = new Int32Array(10);
  for (let id = 0; id < words; id += PIECE) select(buf, rec, best, st, id, Math.min(id + PIECE, words));
  let out = '';
  for (let r = 0; r < st[3]; r++) {
    const p = best[r];
    out += buf.latin1Slice(rec[p + 2], rec[p + 2] + rec[p + 3]) + ' ' + rec[p + 1] + '\n';
  }
  writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', out);
}

main();
