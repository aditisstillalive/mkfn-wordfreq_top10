// Top-10 word frequency counter (make.fun "Fastest Top-10 Word Frequency Sprint in Node").
// Reads the one <id>.in in $MAKEFUN_INPUT_DIR (else /input), writes <id>.out to $MAKEFUN_OUTPUT_DIR (else /output).
//
// The counting runs as WebAssembly assembled here at start-up: V8's baseline wasm compiler (Liftoff) has it running
// at once, with no JS interpreter warm-up and no long optimising compile, which on a 1-4 MB text cost more CPU than
// the counting itself. The file is read straight into the wasm memory, with no copy.
//
// A word is a maximal run of the bytes a..z; any other byte separates words. Counts are exact: each distinct word
// gets a 16-byte record (hash, start, length, count) whose start is its first occurrence in the text; an
// open-addressing table of record ids finds it, the hash only picks the slot and every match is confirmed by length
// and bytes, so no two words ever merge. Ties at a count go in ascending byte order, a word that begins another first.
import { closeSync, fstatSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs';

// ---- A small WebAssembly assembler: every helper returns the bytes of one instruction (i32 only). ----
const uleb = (v) => { const o = []; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; o.push(b); } while (v); return o; };
const sleb = (v) => { const o = []; for (;;) { const b = v & 0x7f; v >>= 7; if ((v === 0 && !(b & 0x40)) || (v === -1 && (b & 0x40))) { o.push(b); return o; } o.push(b | 0x80); } };
const fl = (...xs) => xs.flat();
const get = (x) => [0x20, ...uleb(x)], set = (x) => [0x21, ...uleb(x)], tee = (x) => [0x22, ...uleb(x)];
const K = (v) => [0x41, ...sleb(v | 0)];
const LD8 = [0x2d, 0, 0], ld = (off) => [0x28, 2, ...uleb(off)], st = (off) => [0x36, 2, ...uleb(off)];
const BLOCK = [0x02, 0x40], LOOP = [0x03, 0x40], IF = [0x04, 0x40], ELSE = [0x05], END = [0x0b], RET = [0x0f];
const br = (depth) => [0x0c, ...uleb(depth)], br_if = (depth) => [0x0d, ...uleb(depth)], call = (f) => [0x10, ...uleb(f)];
const EQZ = [0x45], EQ = [0x46], NE = [0x47], GT_S = [0x4a], GT_U = [0x4b], LT_U = [0x49], GE_U = [0x4f], SELECT = [0x1b];
const ADD = [0x6a], SUB = [0x6b], MUL = [0x6c], AND = [0x71], XOR = [0x73], SHL = [0x74], SHR_U = [0x76];

/** A module of i32 functions (each { name, params, locals, body }) exporting them and one memory "mem". */
function wasmModule(funcs) {
  const vec = (items) => [...uleb(items.length), ...items.flat()];
  const section = (id, b) => [id, ...uleb(b.length), ...b];
  const str = (s) => [...uleb(s.length), ...Array.from(s, (ch) => ch.charCodeAt(0))];
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, vec(funcs.map((f) => [0x60, ...vec(Array(f.params).fill([0x7f])), 1, 0x7f]))),
    ...section(3, vec(funcs.map((_, i) => uleb(i)))),
    ...section(5, vec([[0, 1]])),
    ...section(7, vec([[...str('mem'), 2, 0], ...funcs.map((f, i) => [...str(f.name), 0, ...uleb(i)])])),
    ...section(10, vec(funcs.map((f) => { const b = [1, ...uleb(f.locals), 0x7f, ...f.body, 0x0b]; return [...uleb(b.length), ...b]; }))),
  ]);
}

// ---- The word counter: count(n, rec, tab, bits) -> number of distinct words. ----
// Text at [0, n) with a separator byte at n; records at rec (16 bytes each); the id table (id + 1 per 4-byte slot,
// 0 = empty) at tab with 2^bits slots, kept at most half full: when full to half, the next table of twice the
// slots is built just after it from the records' hashes.
const C = { n: 0, rec: 1, tab: 2, bits: 3, i: 4, c: 5, s: 6, h: 7, k: 8, e: 9, shift: 10, mask: 11, limit: 12, words: 13, p: 14, j: 15, l: 16, t: 17 };
// slot(h) = ((h ^ h >>> 16) * 0x85ebca6b) >>> shift: a mix of the hash, its top bits taken.
const slotOf = (h) => fl(get(h), get(h), K(16), SHR_U, XOR, K(0x85ebca6b), MUL, get(C.shift), SHR_U);
const tableSizes = fl(
  K(32), get(C.bits), SUB, set(C.shift),
  K(1), get(C.bits), SHL, K(1), SUB, set(C.mask),
  K(1), get(C.bits), K(1), SUB, SHL, set(C.limit),
);
const COUNT = fl(
  tableSizes,
  BLOCK, LOOP, //                                    $scan: one iteration per separator byte or word
    get(C.i), get(C.n), GE_U, br_if(1),
    get(C.i), LD8, tee(C.c), K(97), SUB, K(26), GE_U,
    IF, get(C.i), K(1), ADD, set(C.i), br(1), END, // not a letter: next byte
    get(C.i), set(C.s), K(0x811c9dc5), set(C.h),
    LOOP, //                                         the word's letters: FNV-1 hash; the separator at n ends the last
      get(C.h), get(C.c), XOR, K(0x01000193), MUL, set(C.h),
      get(C.i), K(1), ADD, tee(C.i), LD8, tee(C.c), K(97), SUB, K(26), LT_U, br_if(0),
    END,
    get(C.i), get(C.s), SUB, set(C.l),
    slotOf(C.h), set(C.k),
    LOOP, //                                         $probe
      get(C.tab), get(C.k), K(2), SHL, ADD, ld(0), tee(C.e), EQZ,
      IF, //                                         an empty slot: the word is new
        get(C.words), get(C.limit), EQ,
        IF, //                                       table half full: build the next one, then probe again
          get(C.tab), get(C.mask), K(1), ADD, K(2), SHL, ADD, set(C.tab),
          get(C.bits), K(1), ADD, set(C.bits),
          tableSizes,
          K(0), set(C.j),
          BLOCK, LOOP,
            get(C.j), get(C.words), GE_U, br_if(1),
            get(C.rec), get(C.j), K(4), SHL, ADD, ld(0), set(C.t),
            fl(get(C.t), get(C.t), K(16), SHR_U, XOR, K(0x85ebca6b), MUL, get(C.shift), SHR_U), set(C.k),
            BLOCK, LOOP,
              get(C.tab), get(C.k), K(2), SHL, ADD, ld(0), EQZ, br_if(1),
              get(C.k), K(1), ADD, get(C.mask), AND, set(C.k), br(0),
            END, END,
            get(C.tab), get(C.k), K(2), SHL, ADD, get(C.j), K(1), ADD, st(0),
            get(C.j), K(1), ADD, set(C.j), br(0),
          END, END,
          slotOf(C.h), set(C.k),
          br(2), //                                  probe again
        END,
        get(C.rec), get(C.words), K(4), SHL, ADD, tee(C.p), get(C.h), st(0),
        get(C.p), get(C.s), st(4), get(C.p), get(C.l), st(8), get(C.p), K(1), st(12),
        get(C.tab), get(C.k), K(2), SHL, ADD, get(C.words), K(1), ADD, tee(C.words), st(0),
        br(2), //                                    next word
      END,
      BLOCK, //                                      $differs: is the slot's word this one?
        get(C.rec), get(C.e), K(1), SUB, K(4), SHL, ADD, tee(C.p), ld(0), get(C.h), NE, br_if(0),
        get(C.p), ld(8), get(C.l), NE, br_if(0),
        get(C.p), ld(4), set(C.t), K(0), set(C.j),
        LOOP,
          get(C.j), get(C.l), EQ,
          IF, get(C.p), get(C.p), ld(12), K(1), ADD, st(12), br(4), END, // same bytes: count it, next word
          get(C.s), get(C.j), ADD, LD8, get(C.t), get(C.j), ADD, LD8, NE, br_if(1),
          get(C.j), K(1), ADD, set(C.j), br(0),
        END,
      END,
      get(C.k), K(1), ADD, get(C.mask), AND, set(C.k), br(0), // next slot
    END,
  END, END,
  get(C.words),
);

// ---- Byte order: cmp(pa, pb) < 0 when the word of record pa comes before that of record pb. ----
const P = { pa: 0, pb: 1, a: 2, b: 3, la: 4, lb: 5, m: 6, j: 7, d: 8 };
const CMP = fl(
  get(P.pa), ld(4), set(P.a), get(P.pb), ld(4), set(P.b),
  get(P.pa), ld(8), set(P.la), get(P.pb), ld(8), set(P.lb),
  get(P.la), get(P.lb), get(P.la), get(P.lb), LT_U, SELECT, set(P.m),
  BLOCK, LOOP,
    get(P.j), get(P.m), GE_U, br_if(1),
    get(P.a), get(P.j), ADD, LD8, get(P.b), get(P.j), ADD, LD8, SUB, tee(P.d),
    IF, get(P.d), RET, END,
    get(P.j), K(1), ADD, set(P.j), br(0),
  END, END,
  get(P.la), get(P.lb), SUB, //                      one begins the other: the shorter first
);

// ---- The best ten: select(words, rec, top) -> m, with top[0 .. m) the record ids, best first. ----
// Insertion into a sorted list of at most ten; once it holds ten, `floor` is the 10th count and a word below it
// (or at it and after the 10th word in byte order) is passed over with one comparison.
const S = { words: 0, rec: 1, top: 2, id: 3, m: 4, floor: 5, p: 6, c: 7, r: 8, o: 9, oc: 10 };
const recOf = (x) => fl(get(S.rec), get(x), K(4), SHL, ADD);
const SELECT_TOP = fl(
  BLOCK, LOOP,
    get(S.id), get(S.words), GE_U, br_if(1),
    BLOCK, //                                        $next
      recOf(S.id), tee(S.p), ld(12), tee(S.c), get(S.floor), LT_U, br_if(0),
      get(S.m), K(10), EQ,
      IF,
        get(S.c), get(S.floor), EQ,
        IF, get(S.p), get(S.rec), get(S.top), ld(36), K(4), SHL, ADD, call(1), K(0), GT_S, br_if(2), END,
      END,
      get(S.m), K(10), LT_U,
      IF, get(S.m), set(S.r), get(S.m), K(1), ADD, set(S.m), ELSE, K(9), set(S.r), END,
      BLOCK, LOOP, //                                move worse words down one place
        get(S.r), EQZ, br_if(1),
        get(S.top), get(S.r), K(2), SHL, ADD, K(4), SUB, ld(0), set(S.o),
        recOf(S.o), ld(12), tee(S.oc), get(S.c), GT_U, br_if(1),
        get(S.oc), get(S.c), EQ,
        IF, get(S.p), recOf(S.o), call(1), K(0), GT_S, br_if(2), END,
        get(S.top), get(S.r), K(2), SHL, ADD, get(S.o), st(0),
        get(S.r), K(1), SUB, set(S.r), br(0),
      END, END,
      get(S.top), get(S.r), K(2), SHL, ADD, get(S.id), st(0),
      get(S.m), K(10), EQ,
      IF, get(S.rec), get(S.top), ld(36), K(4), SHL, ADD, ld(12), set(S.floor), END,
    END,
    get(S.id), K(1), ADD, set(S.id), br(0),
  END, END,
  get(S.m),
);

const WASM = wasmModule([
  { name: 'count', params: 4, locals: 14, body: COUNT },
  { name: 'cmp', params: 2, locals: 7, body: CMP },
  { name: 'select', params: 3, locals: 8, body: SELECT_TOP },
]);

// ---- Driver: lay out the memory, read the file into it, count, select, write the answer. ----
function main() {
  const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  let name = '';
  for (const f of readdirSync(inDir)) if (f.endsWith('.in')) { name = f; break; }
  const fd = openSync(inDir + '/' + name, 'r');
  const size = fstatSync(fd).size;

  // At most size/2 + 1 distinct words; the first table has about one slot per 16 bytes of text, and all the
  // tables it may grow through fit in twice the last one. Untouched pages of the memory cost nothing.
  let bits = 12;
  while (bits < 17 && (1 << bits) < (size >>> 4)) bits++;
  const maxWords = (size >>> 1) + 1;
  let maxBits = bits;
  while ((1 << (maxBits - 1)) < maxWords) maxBits++;
  const rec = (size + 64) & ~15;
  const tab = rec + maxWords * 16;
  const top = tab + (2 << maxBits) * 4;

  const wasm = new WebAssembly.Instance(new WebAssembly.Module(WASM)).exports;
  wasm.mem.grow(Math.ceil((top + 64) / 65536));
  const mem = Buffer.from(wasm.mem.buffer);
  let got = 0;
  while (got < size) {
    const r = readSync(fd, mem, got, size - got, got);
    if (r <= 0) break;
    got += r;
  }
  closeSync(fd);
  mem[got] = 32;

  const words = wasm.count(got, rec, tab, bits);
  const m = wasm.select(words, rec, top);
  const i32 = new Int32Array(wasm.mem.buffer);
  let out = '';
  for (let r = 0; r < m; r++) {
    const p = (rec >> 2) + i32[(top >> 2) + r] * 4;
    out += mem.latin1Slice(i32[p + 1], i32[p + 1] + i32[p + 2]) + ' ' + i32[p + 3] + '\n';
  }
  writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', out);
}

main();
