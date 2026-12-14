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
- the hot functions (`count`, `rehash`, `select`) take all they use as arguments, with no module-level state, and
  the driver calls them on 32 KiB pieces, so V8 optimises them between calls rather than replacing a running loop;
- the file is read into one Buffer with a separator byte after it, and scanned byte by byte for `a`..`z`, with
  no regular expression or string;
- each distinct word gets a record of four int32s (key, count, first offset, length) in one `Int32Array`, found
  through an open-addressing `Int32Array` table of record ids kept at most half full. The key packs the letters
  5 bits each, so a word of up to 6 letters matches by key and length exactly; a longer one also byte by byte.
  Words with equal keys are never merged;
- when the table is half full it grows once, to the distinct words projected over the text, not step by step;
- one pass over the records keeps the best ten (count first, then byte order, a word that begins another first),
  and only those ten become strings.

`node test/check.mjs [kit-dir]` compares it with a reference that splits on `[^a-z]+`, counts in a `Map` and
sorts everything, on generated texts made to catch the usual mistakes (ties at the 10th place, prefixes, counts
past 65,535, 90,000 distinct words, 3,000-letter words sharing prefixes, words across 4 KiB to 1 MiB offsets,
other bytes, no final LF), and on the kit's public examples when given the kit. During development it also passed
a build with every long word's key and every table slot forced equal.

MIT licensed.
