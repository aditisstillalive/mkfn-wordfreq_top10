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
- the counter is WebAssembly that `main.mjs` assembles at start-up with a small assembler of its own
  (`count`, `cmp`, `select`). Liftoff, V8's baseline wasm compiler, has it running at once. The same loop in
  JavaScript spent more CPU in the interpreter and in TurboFan's compile than in counting;
- the file is read straight into the wasm memory, with a separator byte after it so the scanner needs no bounds checks;
- one byte-level pass finds each run of `a`..`z` and hashes it as it goes (FNV-1), with no regular expression or string;
- each distinct word gets a 16-byte record (hash, first offset, length, count), found through an open-addressing table
  of record ids that doubles when half full. The hash only picks the slot: every match is confirmed by length and
  bytes, so words with equal hashes are never merged;
- one pass over the records keeps the best ten (count first, then byte order, a word that begins another first),
  and only those ten become strings.

Measured on this repo's own adversarial inputs and the public practice test against a reference that splits on
`[^a-z]+`, counts in a `Map` and sorts everything, including a build with every hash forced equal.

MIT licensed.
