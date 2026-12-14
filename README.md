# mkfn-wordfreq_top10

[![bounty](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)
[![rank](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/aditisstillalive/mkfn-wordfreq_top10/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)
[![reward](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/aditisstillalive/mkfn-wordfreq_top10/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)

Entry for the make.fun bounty **Fastest Top-10 Word Frequency Sprint in Node**: the ten most frequent
lowercase ASCII words of a text, with exact counts, at the least CPU.

`node main.ts` reads the one file in `/input` (or `$MAKEFUN_INPUT_DIR`) and writes `/output/<id>.out`
(or `$MAKEFUN_OUTPUT_DIR`): one `word count` line per word, highest count first, ties in ascending byte order.

How it works:

- `main.ts` is one import line: Node.js 22 strips types from `main.ts` at a CPU cost that grows with its size,
  so the program is `main.mjs`;
- the counter is WebAssembly (`count`, `rehash`, `select`, `cmp`), written in `wasm/build.mjs` with a small
  assembler of its own and held in `main.mjs` as base64 (`node wasm/build.mjs --check` confirms they agree).
  Liftoff, V8's baseline wasm compiler, has it running at once. The same loop in JavaScript spent more CPU in the
  interpreter and in TurboFan's compile than in counting;
- the driver calls `count` on 32 KiB pieces: wasm has no on-stack replacement, so later pieces run the optimised
  code V8 builds in the background;
- the file is read straight into the wasm memory, with a separator byte and zeros after it;
- the scanner tests 8 bytes at a time for `a`..`z` (SWAR: a few 64-bit adds and masks, then a count of trailing
  zeros to find where a word starts and ends), with no regular expression or string;
- each distinct word gets a 32-byte record (first 8 bytes, hash, count, first offset, length), found through an
  open-addressing table of record ids kept at most half full. A word of up to 8 letters matches by its bytes and
  length exactly; a longer one also by hash and then byte by byte. Words with equal hashes are never merged;
- memory stays a few MB: past about 32 MB V8 answers a wasm memory with a full garbage collection. When the table
  is half full the driver moves the records and grows the table once, to the distinct words projected over the text;
- one pass over the records keeps the best ten (count first, then byte order, a word that begins another first),
  and only those ten become strings.

`node test/check.mjs [kit-dir]` compares it with a reference that splits on `[^a-z]+`, counts in a `Map` and
sorts everything, on generated texts made to catch the usual mistakes (ties at the 10th place, prefixes, counts
past 65,535, 90,000 distinct words, 3,000-letter words sharing prefixes, words across 4 KiB to 1 MiB offsets,
other bytes, no final LF), on the kit's public examples when given the kit, and checks the wasm build. During
development it also passed builds with every hash forced equal and with tiny pieces and tables.

MIT licensed.
