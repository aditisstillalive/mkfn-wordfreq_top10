// Checks main.ts against a plain reference on generated texts made to catch the usual mistakes.
//   node test/check.mjs [kit-dir]   (with a make.fun kit directory, also its public examples)
// The reference: the text read as latin1, split at every byte that is not a..z, counted in a Map, every word
// sorted (count down, then byte order), the first ten kept. Exits 1 on any difference.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;

function reference(bytes) {
  const counts = new Map();
  for (const w of Buffer.from(bytes).toString('latin1').split(/[^a-z]+/)) if (w) counts.set(w, (counts.get(w) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, 10).map(([w, c]) => `${w} ${c}\n`).join('');
}

let seed = 20261214;
const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296;
const ri = (n) => Math.floor(rnd() * n);
const word = (a, b) => { let n = a + ri(b - a + 1), s = ''; while (n--) s += String.fromCharCode(97 + ri(26)); return s; };
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = ri(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const WS = [' ', '\t', '\n', '\r', '\r\n', '  ', ' \t ', '\n\n', ' \r '];
const join_ = (words, sep = () => WS[ri(WS.length)]) => words.map((w, i) => (i ? sep() : '') + w).join('');
const repeat = (pairs) => pairs.flatMap(([w, c]) => Array(c).fill(w));

const cases = {
  empty: '',
  'whitespace only': ' \t\r\n\r \n  ',
  'one letter': 'x',
  'no LF at the end': ' \tsolo\tsolo\r\nduo  duo duo',
  constructor: 'constructor constructor tostring valueof __proto__ hasownproperty constructor proto',
  'other bytes separate': Buffer.from([0xc3, 0xa9, 0x61, 0x62, 0xff, 0x61, 0x62, 0x20, 0x41, 0x42, 0x61, 0x62, 0x30, 0x61, 0x62, 0x2d, 0x63]),
  'prefix ties': 'b ba abb abab aba ab a ab aba abab abb ba b a zz zz z aa aaa aaaa aaaaa aaaaaa aaaaaaa aaaaaaaa aaaaaaaaa',
  'ties at the 10th': join_(shuffle(repeat([['ab', 26], ['aba', 26], ['abaa', 26], ['abab', 26], ['abb', 26], ['abba', 26], ['abc', 26], ['b', 26], ['ba', 26], ['zz', 26], ['top', 30], ['tops', 29]]))),
  'counts past 65535': join_(shuffle(repeat([['a', 131074], ['bb', 98304], ['ccc', 65536], ['d', 65535], ['ee', 65535], ['fff', 4097], ['g', 1]])), () => ' \t\n'[ri(3)]),
  'many distinct': join_(shuffle([...Array.from({ length: 90000 }, () => word(5, 10)), ...repeat([['hello', 5], ['world', 5]])]), () => ' '),
  'all tie, first in byte order last': (() => {
    const all = [...new Set(Array.from({ length: 40000 }, () => word(3, 12)))].sort();
    const late = all.slice(0, 10).flatMap((w) => [w, w, w]);
    return join_([...shuffle(all.slice(10).flatMap((w) => [w, w, w])), ...late], () => '\n') + '\n';
  })(),
  'long words sharing prefixes': (() => {
    const base = word(2999, 2999);
    const kin = [base, base + 'a', base.slice(0, 1500), base.slice(0, 1501), base.slice(0, 1500) + 'a', base.slice(0, 600),
      base.slice(0, 600) + base.slice(0, 600), base.slice(0, 8), base.slice(0, 9), base.slice(0, 16), base.slice(0, 17),
      base.slice(0, 1499) + (base[1499] === 'z' ? 'y' : 'z') + base.slice(1500)];
    return join_(shuffle([...kin.flatMap((w, i) => Array(20 + (i % 3)).fill(w)), ...Array.from({ length: 300 }, () => word(1, 3))]));
  })(),
  'words across 4 KiB, 64 KiB and 1 MiB': (() => {
    const b = join_(Array.from({ length: 220000 }, () => word(1, 9)), () => ' ').split('');
    for (const off of [4096, 16384, 65536, 1048576]) for (let k = off - 5; k < off + 5; k++) b[k] = 'q';
    return b.join('').trim();
  })(),
  'prose-like': (() => {
    const vocab = Array.from({ length: 20000 }, () => word(1, 12));
    vocab[4] = 'constructor';
    return join_(Array.from({ length: 220000 }, () => vocab[Math.floor(20000 * rnd() ** 3)]));
  })(),
};

const work = mkdtempSync(join(tmpdir(), 'wordfreq-'));
let failed = 0;
function run(name, input, expected) {
  const inDir = join(work, 'in'), outDir = join(work, 'out');
  rmSync(inDir, { recursive: true, force: true }); rmSync(outDir, { recursive: true, force: true });
  mkdirSync(inDir); mkdirSync(outDir);
  writeFileSync(join(inDir, 'case.in'), input);
  execFileSync(process.execPath, [join(root, 'main.ts')], { env: { ...process.env, MAKEFUN_INPUT_DIR: inDir, MAKEFUN_OUTPUT_DIR: outDir } });
  const got = readFileSync(join(outDir, 'case.out'), 'latin1');
  const ok = got === expected;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}

for (const [name, text] of Object.entries(cases)) run(name, text, reference(Buffer.from(text)));

const kit = process.argv[2];
if (kit && existsSync(join(kit, 'examples/input'))) {
  for (const f of readdirSync(join(kit, 'examples/input'))) {
    const id = f.slice(0, -3);
    run(`kit example ${id}`, readFileSync(join(kit, 'examples/input', f)), readFileSync(join(kit, 'examples/reference', id + '.out'), 'latin1'));
  }
}

try {
  execFileSync(process.execPath, [join(root, 'wasm/build.mjs'), '--check'], { stdio: 'inherit' });
} catch {
  failed++;
}
rmSync(work, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
