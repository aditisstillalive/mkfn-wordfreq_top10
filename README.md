# mkfn-wordfreq_top10

[![bounty](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)
[![rank](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/aditisstillalive/mkfn-wordfreq_top10/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)
[![reward](https://make.fun/badge/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636/aditisstillalive/mkfn-wordfreq_top10/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-top-10-word-frequency-sprint-in-b36d0636)

Entry for the make.fun bounty **Fastest Top-10 Word Frequency Sprint in Node**: the ten most frequent
lowercase ASCII words of a text, with exact counts, at the least CPU.

`node main.ts` reads the one file in `/input` (or `$MAKEFUN_INPUT_DIR`) and writes `/output/<id>.out`
(or `$MAKEFUN_OUTPUT_DIR`): one `word count` line per word, highest count first, ties in ascending byte order.

How it works:

- the whole file is read once into a buffer with a trailing space sentinel, so the scanner needs no bounds checks;
- one byte-level pass finds each run of `a`..`z` and hashes it as it goes, with no regular expression or string;
- words are keyed by their offset and length in that buffer in an open-addressing table (one `Int32Array`);
  the hash only picks the slot, and a match is confirmed byte by byte, so colliding words are never merged;
- one pass over the table keeps the best ten, and only those ten become strings.

MIT licensed.
