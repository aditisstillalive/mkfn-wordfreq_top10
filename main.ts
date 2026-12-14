// Top-10 word frequency sprint (make.fun, Node.js 22): reads the one file in /input, writes /output/<id>.out.
// A word is a maximal run of bytes a..z; every other byte separates words. Counts are exact: words are keyed
// by their bytes in the input buffer (offset + length) in an open-addressing table, hashes only pick a slot.
import { closeSync, fstatSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs';

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

let name = '';
for (const f of readdirSync(inDir)) if (f.endsWith('.in')) { name = f; break; }
const id = name.slice(0, -3);

// Whole file in one read, plus one trailing space so every word ends before the buffer does.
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
const n = got;
buf[n] = 32;

// Table slot k occupies tab[4k .. 4k+3] = hash, start, length, count (count 0 = empty).
let bits = 12;
while (bits < 18 && (1 << bits) < (n >>> 3)) bits++;
let shift = 32 - bits;
let cap = 1 << bits;
let tab = new Int32Array(cap * 4);
let used = 0;

function slotOf(h: number): number {
  return Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> shift;
}

function grow(): void {
  const old = tab;
  bits++;
  shift = 32 - bits;
  cap = 1 << bits;
  tab = new Int32Array(cap * 4);
  const mask = cap - 1;
  for (let o = 0; o < old.length; o += 4) {
    if (old[o + 3] === 0) continue;
    let k = slotOf(old[o]);
    while (tab[k * 4 + 3] !== 0) k = (k + 1) & mask;
    const p = k * 4;
    tab[p] = old[o]; tab[p + 1] = old[o + 1]; tab[p + 2] = old[o + 2]; tab[p + 3] = old[o + 3];
  }
}

function count(): void {
  let i = 0;
  while (i < n) {
    let c = buf[i];
    if (c < 97 || c > 122) { i++; continue; }
    const s = i;
    let h = 0x811c9dc5;
    do {
      h = Math.imul(h ^ c, 0x01000193);
      c = buf[++i];
    } while (c >= 97 && c <= 122);
    const len = i - s;
    const mask = cap - 1;
    let k = slotOf(h);
    for (;;) {
      const p = k * 4;
      if (tab[p + 3] === 0) {
        tab[p] = h; tab[p + 1] = s; tab[p + 2] = len; tab[p + 3] = 1;
        if (++used * 2 > cap) grow();
        break;
      }
      if (tab[p] === h && tab[p + 2] === len) {
        const t = tab[p + 1];
        let j = 0;
        while (j < len && buf[s + j] === buf[t + j]) j++;
        if (j === len) { tab[p + 3]++; break; }
      }
      k = (k + 1) & mask;
    }
  }
}

// Byte order of two words in buf: negative when (s1,l1) comes first.
function cmpWords(s1: number, l1: number, s2: number, l2: number): number {
  const m = l1 < l2 ? l1 : l2;
  for (let j = 0; j < m; j++) {
    const d = buf[s1 + j] - buf[s2 + j];
    if (d !== 0) return d;
  }
  return l1 - l2;
}

count();

// Best ten: higher count first, ties in ascending byte order.
const topS: number[] = [], topL: number[] = [], topC: number[] = [];
for (let p = 0; p < tab.length; p += 4) {
  const c = tab[p + 3];
  if (c === 0) continue;
  const s = tab[p + 1], l = tab[p + 2];
  let m = topC.length;
  if (m === 10) {
    const lc = topC[9];
    if (c < lc || (c === lc && cmpWords(s, l, topS[9], topL[9]) > 0)) continue;
    m = 9;
  }
  while (m > 0 && (topC[m - 1] < c || (topC[m - 1] === c && cmpWords(s, l, topS[m - 1], topL[m - 1]) < 0))) {
    topS[m] = topS[m - 1]; topL[m] = topL[m - 1]; topC[m] = topC[m - 1];
    m--;
  }
  topS[m] = s; topL[m] = l; topC[m] = c;
  if (topC.length > 10) { topS.length = 10; topL.length = 10; topC.length = 10; }
}

let out = '';
for (let r = 0; r < topC.length; r++) out += buf.latin1Slice(topS[r], topS[r] + topL[r]) + ' ' + topC[r] + '\n';
writeFileSync(outDir + '/' + id + '.out', out);
