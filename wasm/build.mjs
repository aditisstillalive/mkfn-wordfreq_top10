// Builds the WebAssembly word counter that main.mjs runs, from the programs below, with a small assembler of its own.
//   node wasm/build.mjs          prints the module as base64 (main.mjs holds it as WASM_BASE64)
//   node wasm/build.mjs --check  exits 1 unless main.mjs holds exactly this build
//
// Memory (main.mjs lays it out): the text at [0, n), a separator byte at n and zeros after it; the best-ten list;
// the records, one per distinct word in order of first occurrence, 32 bytes each:
//   +0  first8  i64  its first 8 bytes (a word of fewer letters: its bytes, zeros above)
//   +8  hash    i32
//   +12 count   i32
//   +16 start   i32  offset of its first occurrence in the text
//   +20 length  i32
// and the table: 2^bits slots of 4 bytes, each 0 (empty) or a record's id + 1, kept at most half full. When the
// table is half full, count stops and main.mjs moves the records to a region twice as big with a table twice as
// big after it, and rehash fills that table: memory grows only as the text needs it (V8 answers a large wasm
// memory with a full garbage collection, which costs more than this whole count).
// A word of up to 8 letters is equal to a record's word exactly when first8 and length are equal (letters are
// never 0); a longer word is also checked by hash and then by its bytes from the 9th on, so no two words merge.
import { readFileSync } from 'node:fs';

// ---- Assembler: each helper returns the bytes of one instruction. ----
const uleb = (v) => { const o = []; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; o.push(b); } while (v); return o; };
const sleb = (v) => { v = BigInt.asIntN(64, BigInt(v)); const o = []; for (;;) { const b = Number(v & 0x7fn); v >>= 7n; if ((v === 0n && !(b & 0x40)) || (v === -1n && (b & 0x40))) { o.push(b); return o; } o.push(b | 0x80); } };
const fl = (...xs) => xs.flat(Infinity);
const get = (x) => [0x20, ...uleb(x)], set = (x) => [0x21, ...uleb(x)], tee = (x) => [0x22, ...uleb(x)];
const K = (v) => [0x41, ...sleb(v | 0)], K64 = (v) => [0x42, ...sleb(v)];
const LD8 = [0x2d, 0, 0], ld = (off = 0) => [0x28, 2, ...uleb(off)], st = (off = 0) => [0x36, 2, ...uleb(off)];
const ld64 = (off = 0) => [0x29, 3, ...uleb(off)], st64 = (off = 0) => [0x37, 3, ...uleb(off)];
const BLOCK = [0x02, 0x40], LOOP = [0x03, 0x40], IF = [0x04, 0x40], ELSE = [0x05], END = [0x0b], RET = [0x0f];
const br = (depth) => [0x0c, ...uleb(depth)], br_if = (depth) => [0x0d, ...uleb(depth)], call = (f) => [0x10, ...uleb(f)];
const EQZ = [0x45], EQ = [0x46], NE = [0x47], LT_U = [0x49], GT_S = [0x4a], GT_U = [0x4b], GE_U = [0x4f], SELECT = [0x1b];
const ADD = [0x6a], SUB = [0x6b], AND = [0x71], XOR = [0x73], SHL = [0x74], SHR_U = [0x76];
const EQZ64 = [0x50], NE64 = [0x52], CTZ64 = [0x7a], ADD64 = [0x7c], SUB64 = [0x7d], MUL64 = [0x7e];
const AND64 = [0x83], XOR64 = [0x85], SHL64 = [0x86], SHR_U64 = [0x88], ROTL64 = [0x89];
const WRAP = [0xa7], EXTEND_U = [0xad];

const GLOBALS = ['rec', 'tab', 'bits', 'words', 'm', 'floor'];
const gget = (g) => [0x23, GLOBALS.indexOf(g)], gset = (g) => [0x24, GLOBALS.indexOf(g)];

/** A function: params (i32) and locals by name; body(L) gets each name's index. All functions return one i32. */
function func(name, params, i32s, i64s, body) {
  const L = {};
  [...params, ...i32s, ...i64s].forEach((v, i) => { L[v] = i; });
  return { name, params: params.length, groups: [[i32s.length, 0x7f], [i64s.length, 0x7e]], body: fl(body(L)) };
}

/** The module: its functions, one memory "mem" and GLOBALS (mutable i32), all exported. */
function wasmModule(funcs) {
  const vec = (items) => [...uleb(items.length), ...items.flat()];
  const section = (id, b) => [id, ...uleb(b.length), ...b];
  const str = (s) => [...uleb(s.length), ...Array.from(s, (ch) => ch.charCodeAt(0))];
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, vec(funcs.map((f) => [0x60, ...vec(Array(f.params).fill([0x7f])), 1, 0x7f]))),
    ...section(3, vec(funcs.map((_, i) => uleb(i)))),
    ...section(5, vec([[0, 1]])),
    ...section(6, vec(GLOBALS.map(() => [0x7f, 1, 0x41, 0, 0x0b]))),
    ...section(7, vec([
      [...str('mem'), 2, 0],
      ...funcs.map((f, i) => [...str(f.name), 0, ...uleb(i)]),
      ...GLOBALS.map((g, i) => [...str(g), 3, ...uleb(i)]),
    ])),
    ...section(10, vec(funcs.map((f) => {
      const b = [...vec(f.groups.filter((g) => g[0] > 0).map(([n, t]) => [...uleb(n), t])), ...f.body, 0x0b];
      return [...uleb(b.length), ...b];
    }))),
  ]);
}

// ---- Eight bytes at a time: letters(x) has bit 7 of each byte of x that is a..z set, and no other bit. ----
// With y = x & 0x7f.., y + 0x1f.. sets a byte's bit 7 when its y >= 0x61 ('a') and y + 0x05.. when y >= 0x7b
// (past 'z'), with no carry between bytes; ~x drops the bytes of 0x80 and up.
const LO7 = 0x7f7f7f7f7f7f7f7fn, HI = 0x8080808080808080n, TO_A = 0x1f1f1f1f1f1f1f1fn, PAST_Z = 0x0505050505050505n;
const letters = (x, y) => fl(
  get(x), K64(LO7), AND64, tee(y), K64(TO_A), ADD64,
  get(y), K64(PAST_Z), ADD64, K64(-1), XOR64, AND64,
  get(x), K64(-1), XOR64, AND64, K64(HI), AND64,
);
/** The low `bytes` bytes of the i64 on the stack, `bytes` < 8 an i32 local. */
const lowBytes = (bytes) => fl(K64(1), get(bytes), K(3), SHL, EXTEND_U, SHL64, K64(1), SUB64, AND64);
const GOLDEN = 0x9e3779b97f4a7c15n;

// ---- count(i, end) -> where it stopped: counts the words that start in [i, end); one running past end is finished.
// When a new word finds the table half full it returns ~s (negative), s the word's start: the driver makes room,
// calls rehash and calls count again from s. The driver calls it on 32 KiB pieces: wasm has no on-stack
// replacement, so one long call would run in Liftoff code to its end, while later calls pick up the code V8
// optimises in the background once count is hot.
const COUNT = func('count', ['i', 'end'],
  ['rec', 'tab', 'shift', 'mask', 'limit', 'words', 's', 'l', 'h', 'k', 'p', 'e', 'j', 't', 'r'],
  ['x', 'y', 'm', 'key', 'hk'], (L) => {
    const entry = (k) => fl(get(L.tab), get(k), K(2), SHL, ADD);
    return [
      gget('rec'), set(L.rec), gget('tab'), set(L.tab), gget('words'), set(L.words),
      K(32), gget('bits'), SUB, set(L.shift),
      K(1), gget('bits'), SHL, K(1), SUB, set(L.mask),
      K(1), gget('bits'), K(1), SUB, SHL, set(L.limit),
      BLOCK, LOOP, //                                          $scan
        get(L.i), get(L.end), GE_U, br_if(1),
        get(L.i), ld64(), set(L.x),
        letters(L.x, L.y), tee(L.m), EQZ64,
        IF, get(L.i), K(8), ADD, set(L.i), br(1), END, //   eight separators
        get(L.i), get(L.m), CTZ64, WRAP, K(3), SHR_U, ADD, tee(L.i), set(L.s),
        LOOP, //                                             to the word's end; the separator at n ends the last
          get(L.i), ld64(), set(L.x),
          letters(L.x, L.y), K64(HI), XOR64, tee(L.m), EQZ64,
          IF, get(L.i), K(8), ADD, set(L.i), br(1), END,
          get(L.i), get(L.m), CTZ64, WRAP, K(3), SHR_U, ADD, set(L.i),
        END,
        get(L.i), get(L.s), SUB, set(L.l),
        get(L.s), ld64(), set(L.key),
        get(L.l), K(8), LT_U, IF, get(L.key), lowBytes(L.l), set(L.key), END,
        get(L.key), set(L.hk),
        get(L.l), K(8), GT_U,
        IF, //                                               a longer word: fold in the rest, 8 bytes at a time
          get(L.s), K(8), ADD, set(L.j),
          BLOCK, LOOP,
            get(L.j), get(L.i), GE_U, br_if(1),
            get(L.j), ld64(), set(L.x),
            get(L.i), get(L.j), SUB, tee(L.r), K(8), LT_U, IF, get(L.x), lowBytes(L.r), set(L.x), END,
            get(L.hk), K64(23), ROTL64, get(L.x), XOR64, K64(GOLDEN), MUL64, set(L.hk),
            get(L.j), K(8), ADD, set(L.j), br(0),
          END, END,
        END,
        get(L.hk), K64(GOLDEN), MUL64, K64(32), SHR_U64, WRAP, set(L.h),
        get(L.h), get(L.shift), SHR_U, set(L.k),
        LOOP, //                                             $probe
          entry(L.k), ld(), tee(L.e), EQZ,
          IF, //                                             an empty slot: the word is new
            get(L.words), get(L.limit), EQ,
            IF, get(L.words), gset('words'), get(L.s), K(-1), XOR, RET, END, // table half full: to the driver
            get(L.rec), get(L.words), K(5), SHL, ADD, tee(L.p), get(L.key), st64(0),
            get(L.p), get(L.h), st(8), get(L.p), K(1), st(12), get(L.p), get(L.s), st(16), get(L.p), get(L.l), st(20),
            entry(L.k), get(L.words), K(1), ADD, tee(L.words), st(),
            br(2), //                                        next word
          END,
          get(L.rec), get(L.e), K(1), SUB, K(5), SHL, ADD, set(L.p),
          BLOCK, //                                          $differs: is the record's word this one?
            get(L.p), ld64(0), get(L.key), NE64, br_if(0),
            get(L.p), ld(20), get(L.l), NE, br_if(0),
            get(L.l), K(8), GT_U,
            IF,
              get(L.p), ld(8), get(L.h), NE, br_if(1),
              get(L.p), ld(16), set(L.t), K(8), set(L.j),
              BLOCK, LOOP,
                get(L.j), get(L.l), GE_U, br_if(1),
                get(L.s), get(L.j), ADD, ld64(), get(L.t), get(L.j), ADD, ld64(), XOR64, set(L.x),
                get(L.l), get(L.j), SUB, tee(L.r), K(8), LT_U, IF, get(L.x), lowBytes(L.r), set(L.x), END,
                get(L.x), EQZ64, EQZ, br_if(3),
                get(L.j), K(8), ADD, set(L.j), br(0),
              END, END,
            END,
            get(L.p), get(L.p), ld(12), K(1), ADD, st(12),
            br(2), //                                        same word: counted, next word
          END,
          get(L.k), K(1), ADD, get(L.mask), AND, set(L.k), br(0),
        END,
      END, END,
      get(L.words), gset('words'),
      get(L.i),
    ];
  });

// ---- rehash() -> 0: enters every record's id + 1 in the table (all zeros) of 2^bits slots at tab.
const REHASH = func('rehash', [], ['rec', 'tab', 'shift', 'mask', 'id', 'k'], [], (L) => [
  gget('rec'), set(L.rec), gget('tab'), set(L.tab),
  K(32), gget('bits'), SUB, set(L.shift), K(1), gget('bits'), SHL, K(1), SUB, set(L.mask),
  BLOCK, LOOP,
    get(L.id), gget('words'), GE_U, br_if(1),
    get(L.rec), get(L.id), K(5), SHL, ADD, ld(8), get(L.shift), SHR_U, set(L.k),
    BLOCK, LOOP,
      get(L.tab), get(L.k), K(2), SHL, ADD, ld(), EQZ, br_if(1),
      get(L.k), K(1), ADD, get(L.mask), AND, set(L.k), br(0),
    END, END,
    get(L.tab), get(L.k), K(2), SHL, ADD, get(L.id), K(1), ADD, st(),
    get(L.id), K(1), ADD, set(L.id), br(0),
  END, END,
  K(0),
]);

// ---- cmp(pa, pb) < 0 when the word of record pa comes first in byte order; one that begins another comes first.
const CMP = func('cmp', ['pa', 'pb'], ['a', 'b', 'la', 'lb', 'n', 'j', 'd'], [], (L) => [
  get(L.pa), ld(16), set(L.a), get(L.pb), ld(16), set(L.b),
  get(L.pa), ld(20), set(L.la), get(L.pb), ld(20), set(L.lb),
  get(L.la), get(L.lb), get(L.la), get(L.lb), LT_U, SELECT, set(L.n),
  BLOCK, LOOP,
    get(L.j), get(L.n), GE_U, br_if(1),
    get(L.a), get(L.j), ADD, LD8, get(L.b), get(L.j), ADD, LD8, SUB, tee(L.d),
    IF, get(L.d), RET, END,
    get(L.j), K(1), ADD, set(L.j), br(0),
  END, END,
  get(L.la), get(L.lb), SUB,
]);

// ---- select(from, to, top) -> m: offers records [from, to) to the best ten, kept at top[0 .. m) as record
// addresses (4 bytes each), best first: count first, then byte order. Insertion into a sorted list of at most
// ten; once it holds ten, `floor` is the 10th count and a word below it, or at it and after the 10th word in byte
// order, is passed over. m and floor carry over between calls (the driver calls it on pieces, as it does count).
const SELECT_TOP = func('select', ['from', 'to', 'top'], ['p', 'endp', 'm', 'floor', 'c', 'r', 'o', 'oc'], [], (L) => [
  gget('rec'), get(L.from), K(5), SHL, ADD, set(L.p),
  gget('rec'), get(L.to), K(5), SHL, ADD, set(L.endp),
  gget('m'), set(L.m), gget('floor'), set(L.floor),
  BLOCK, LOOP,
    get(L.p), get(L.endp), GE_U, br_if(1),
    BLOCK, //                                                $next
      get(L.p), ld(12), tee(L.c), get(L.floor), LT_U, br_if(0),
      get(L.m), K(10), EQ,
      IF,
        get(L.c), get(L.floor), EQ,
        IF, get(L.p), get(L.top), ld(36), call(1), K(0), GT_S, br_if(2), END,
      END,
      get(L.m), K(10), LT_U,
      IF, get(L.m), set(L.r), get(L.m), K(1), ADD, set(L.m), ELSE, K(9), set(L.r), END,
      BLOCK, LOOP, //                                        move worse words down one place
        get(L.r), EQZ, br_if(1),
        get(L.top), get(L.r), K(2), SHL, ADD, K(4), SUB, ld(), set(L.o),
        get(L.o), ld(12), tee(L.oc), get(L.c), GT_U, br_if(1),
        get(L.oc), get(L.c), EQ,
        IF, get(L.p), get(L.o), call(1), K(0), GT_S, br_if(2), END,
        get(L.top), get(L.r), K(2), SHL, ADD, get(L.o), st(),
        get(L.r), K(1), SUB, set(L.r), br(0),
      END, END,
      get(L.top), get(L.r), K(2), SHL, ADD, get(L.p), st(),
      get(L.m), K(10), EQ,
      IF, get(L.top), ld(36), ld(12), set(L.floor), END,
    END,
    get(L.p), K(32), ADD, set(L.p), br(0),
  END, END,
  get(L.m), gset('m'), get(L.floor), gset('floor'),
  get(L.m),
]);

export const WASM = wasmModule([COUNT, CMP, SELECT_TOP, REHASH]);
const base64 = Buffer.from(WASM).toString('base64');

if (process.argv.includes('--check')) {
  const src = readFileSync(new URL('../main.mjs', import.meta.url), 'latin1');
  const held = /const WASM_BASE64 =\s*'([^']*)'/.exec(src);
  if (!held || held[1] !== base64) { console.error('main.mjs does not hold this build of wasm/build.mjs'); process.exit(1); }
  console.log('main.mjs holds this build (' + WASM.length + ' bytes)');
} else if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  console.log(base64);
}
