// Top-10 word frequency counter (make.fun "Fastest Top-10 Word Frequency Sprint in Node").
// Reads the one <id>.in in $MAKEFUN_INPUT_DIR (else /input), writes <id>.out to $MAKEFUN_OUTPUT_DIR (else /output).
//
// The counting is WebAssembly: wasm/build.mjs assembles it from its source there and prints it as WASM_BASE64
// below (`node wasm/build.mjs --check` confirms this file holds that build). V8's baseline wasm compiler (Liftoff)
// has it running at once, with no JS interpreter warm-up and no long optimising compile; the file is read straight
// into the wasm memory, with no copy.
//
// A word is a maximal run of the bytes a..z; any other byte separates words. The scanner tests 8 bytes at a time
// for letters. Counts are exact: every distinct word has a 32-byte record (first 8 bytes, hash, count, first
// offset, length), found through an open-addressing table of record ids; a word of up to 8 letters matches a
// record by its bytes and length, and a longer one also by hash and then byte by byte, so words with equal hashes
// never merge. The best ten go count first, then ascending byte order, a word that begins another first.
import { closeSync, fstatSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs';

const WASM_BASE64 =
  'AGFzbQEAAAABGARgAn9/AX9gAn9/AX9gA39/fwF/YAABfwMFBAABAgMFAwEAAQYfBn8BQQALfwFBAAt/AUEAC38BQQALfwFBAAt/AUEACwdOCwNtZW0CAAVjb3VudAAAA2NtcAABBnNlbGVjdAACBnJlaGFzaAADA3JlYwMAA3RhYgMBBGJpdHMDAgV3b3JkcwMDAW0DBAVmbG9vcgMFCpUJBMUFAg9/BX4jACECIwEhAyMDIQdBICMCayEEQQEjAnRBAWshBUEBIwJBAWt0IQYCQANAIAAgAU8NASAAKQMAIREgEUL//v379+/fv/8AgyISQp++/Pjx48ePH3wgEkKFipSo0KDBggV8Qn+FgyARQn+Fg0KAgYKEiJCgwIB/gyITUARAIABBCGohAAwBCyAAIBN6p0EDdmoiACEIA0AgACkDACERIBFC//79+/fv37//AIMiEkKfvvz48ePHjx98IBJChYqUqNCgwYIFfEJ/hYMgEUJ/hYNCgIGChIiQoMCAf4NCgIGChIiQoMCAf4UiE1AEQCAAQQhqIQAMAQsgACATeqdBA3ZqIQALIAAgCGshCSAIKQMAIRQgCUEISQRAIBRCASAJQQN0rYZCAX2DIRQLIBQhFSAJQQhLBEAgCEEIaiEOAkADQCAOIABPDQEgDikDACERIAAgDmsiEEEISQRAIBFCASAQQQN0rYZCAX2DIRELIBVCF4kgEYVClfip+pe33puef34hFSAOQQhqIQ4MAAsLCyAVQpX4qfqXt96bnn9+QiCIpyEKIAogBHYhCwNAIAMgC0ECdGooAgAiDUUEQCAHIAZGBEAgByQDIAhBf3MPCyACIAdBBXRqIgwgFDcDACAMIAo2AgggDEEBNgIMIAwgCDYCECAMIAk2AhQgAyALQQJ0aiAHQQFqIgc2AgAMAgsgAiANQQFrQQV0aiEMAkAgDCkDACAUUg0AIAwoAhQgCUcNACAJQQhLBEAgDCgCCCAKRw0BIAwoAhAhD0EIIQ4CQANAIA4gCU8NASAIIA5qKQMAIA8gDmopAwCFIREgCSAOayIQQQhJBEAgEUIBIBBBA3SthkIBfYMhEQsgEVBFDQMgDkEIaiEODAALCwsgDCAMKAIMQQFqNgIMDAILIAtBAWogBXEhCwwACwsLIAckAyAAC2ABB38gACgCECECIAEoAhAhAyAAKAIUIQQgASgCFCEFIAQgBSAEIAVJGyEGAkADQCAHIAZPDQEgAiAHai0AACADIAdqLQAAayIIBEAgCA8LIAdBAWohBwwACwsgBCAFawv0AQEIfyMAIABBBXRqIQMjACABQQV0aiEEIwQhBSMFIQYCQANAIAMgBE8NAQJAIAMoAgwiByAGSQ0AIAVBCkYEQCAHIAZGBEAgAyACKAIkEAFBAEoNAgsLIAVBCkkEQCAFIQggBUEBaiEFBUEJIQgLAkADQCAIRQ0BIAIgCEECdGpBBGsoAgAhCSAJKAIMIgogB0sNASAKIAdGBEAgAyAJEAFBAEoNAgsgAiAIQQJ0aiAJNgIAIAhBAWshCAwACwsgAiAIQQJ0aiADNgIAIAVBCkYEQCACKAIkKAIMIQYLCyADQSBqIQMMAAsLIAUkBCAGJAUgBQt1AQZ/IwAhACMBIQFBICMCayECQQEjAnRBAWshAwJAA0AgBCMDTw0BIAAgBEEFdGooAgggAnYhBQJAA0AgASAFQQJ0aigCAEUNASAFQQFqIANxIQUMAAsLIAEgBUECdGogBEEBajYCACAEQQFqIQQMAAsLQQAL';

const PIECE = 32768; // bytes of text, or records, per call: later calls run the code V8 optimises meanwhile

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

function main() {
  const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  let name = '';
  for (const f of readdirSync(inDir)) if (f.endsWith('.in')) { name = f; break; }
  const fd = openSync(inDir + '/' + name, 'r');
  const size = fstatSync(fd).size;

  // Memory: the text, a separator byte and at least 63 zero bytes (the scanner reads 8 bytes at a time past a
  // word's end); the best-ten list (64 bytes); room for 2^(bits-1) records of 32 bytes; the table of 2^bits
  // slots of 4 bytes, about one slot per 16 bytes of text. A few MB in all: a large wasm memory costs V8 a full
  // garbage collection, so it grows only when the text has more distinct words than that.
  let bits = 12;
  while (bits < 17 && (1 << bits) < (size >>> 4)) bits++;
  const top = (size + 64 + 63) & ~63;
  let rec = top + 64;
  let tab = rec + (1 << (bits - 1)) * 32;
  let end = tab + (4 << bits);

  const wasm = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(WASM_BASE64, 'base64'))).exports;
  wasm.mem.grow(Math.ceil(end / 65536) - 1);
  let mem = Buffer.from(wasm.mem.buffer);
  let got = 0;
  while (got < size) {
    const r = readSync(fd, mem, got, size - got, got);
    if (r <= 0) break;
    got += r;
  }
  closeSync(fd);
  mem[got] = 32;

  wasm.rec.value = rec;
  wasm.tab.value = tab;
  wasm.bits.value = bits;
  for (let i = 0; i < got; ) {
    i = wasm.count(i, Math.min(i + PIECE, got));
    if (i < 0) {
      // The table is half full: records to a bigger region at the end and a bigger table after it, at least twice
      // as big and big enough for the distinct words seen so far projected over the whole text, so that a text of
      // many distinct words grows once, not over and over.
      i = ~i;
      const projected = Math.min(wasm.words.value * (got / Math.max(i, 1)) * 1.25, maxDistinct(got));
      bits++;
      while ((1 << (bits - 1)) < projected) bits++;
      const from = rec;
      rec = (end + 63) & ~63;
      tab = rec + (1 << (bits - 1)) * 32;
      end = tab + (4 << bits);
      if (end > mem.length) wasm.mem.grow(Math.ceil((end - mem.length) / 65536));
      mem = Buffer.from(wasm.mem.buffer);
      mem.copyWithin(rec, from, from + wasm.words.value * 32);
      wasm.rec.value = rec;
      wasm.tab.value = tab;
      wasm.bits.value = bits;
      wasm.rehash();
    }
  }
  const words = wasm.words.value;
  for (let id = 0; id < words; id += PIECE) wasm.select(id, Math.min(id + PIECE, words), top);
  const m = wasm.m.value;

  const i32 = new Int32Array(wasm.mem.buffer);
  let out = '';
  for (let r = 0; r < m; r++) {
    const p = i32[(top >> 2) + r] >> 2;
    out += mem.latin1Slice(i32[p + 4], i32[p + 4] + i32[p + 5]) + ' ' + i32[p + 3] + '\n';
  }
  writeFileSync(outDir + '/' + name.slice(0, -3) + '.out', out);
}

main();
