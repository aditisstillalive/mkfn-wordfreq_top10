// Entry: Node.js 22 strips types from main.ts at a CPU cost that grows with its size, so main.ts only loads
// main.mjs, the top-10 word counter in plain JavaScript.
import './main.mjs';
