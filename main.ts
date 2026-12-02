// Nonogram solver for make.fun's "Build the best nonogram solver" bounty.
// Reads /input/<id>/puzzle.txt ("<width> <height>", then the row clues, then the column
// clues, an empty line's clue is "0") and writes /output/<id>/solution.txt ('#' filled,
// '.' empty). Method: exact line solving by dynamic programming over block placements
// (with completion counts), constraint propagation to a fixed point, then depth-first
// search that branches on the placements of the most constrained line, or on its
// best-splitting cell. All budgets are work counts, never the clock, so two runs write
// the same bytes. A puzzle the budget leaves unsolved is answered with the propagated
// partial grid (unknown cells empty), which keeps the stated format.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0, FILLED = 1, EMPTY = 2;
const COUNT_CAP = 1e6; // completion counts are capped; only their order matters

// Solve one line exactly. s: Int8Array of UNKNOWN/FILLED/EMPTY, clue: block lengths.
// Returns null on contradiction, else { forced, total, fill, empty } where forced[x] is
// UNKNOWN when both values still occur, fill[x]/empty[x] the (capped) number of
// completions with cell x filled / empty. The DP tables live in two flat arrays and
// fill[] is accumulated with a difference array (each block placement adds its count
// to a whole interval), which keeps every returned value identical to the naive
// per-cell accumulation — capping commutes with summing non-negative terms — while
// cutting the per-solve cost several-fold (verified against the naive version and
// against brute-force enumeration on random lines).
function solveLine(s, clue) {
  const n = s.length, m = clue.length, W = m + 1;
  const pE = new Int32Array(n + 1), pF = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) { pE[i + 1] = pE[i] + (s[i] === EMPTY ? 1 : 0); pF[i + 1] = pF[i] + (s[i] === FILLED ? 1 : 0); }
  const blockOK = (i, k) => {
    const L = clue[k];
    return i + L <= n && pE[i + L] - pE[i] === 0 && (i + L === n || s[i + L] !== FILLED);
  };
  // F[i*W+k]: completions of the suffix starting at cell i (a fresh position) using
  // blocks k..m-1. G[i*W+k]: completions of the prefix ending at cell i (fresh) using
  // blocks 0..k-1. A block step consumes the separator after the block, so a block
  // ending exactly at i lands in G[i + 1], a detail the empty[] count below handles.
  const F = new Float64Array((n + 1) * W), G = new Float64Array((n + 1) * W);
  F[n * W + m] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const base = i * W, next = (i + 1) * W;
    for (let k = 0; k <= m; k++) {
      let v = 0;
      if (s[i] !== FILLED) v += F[next + k];
      if (k < m && blockOK(i, k)) v += F[Math.min(i + clue[k] + 1, n) * W + k + 1];
      F[base + k] = v > COUNT_CAP ? COUNT_CAP : v;
    }
  }
  if (F[0] === 0) return null;
  G[0] = 1;
  for (let i = 0; i < n; i++) {
    const base = i * W;
    for (let k = 0; k <= m; k++) {
      const g = G[base + k];
      if (g === 0) continue;
      if (s[i] !== FILLED) { const t = (i + 1) * W + k; G[t] = Math.min(COUNT_CAP, G[t] + g); }
      if (k < m && blockOK(i, k)) {
        const t = Math.min(i + clue[k] + 1, n) * W + k + 1;
        G[t] = Math.min(COUNT_CAP, G[t] + g);
      }
    }
  }
  const fill = new Float64Array(n), empty = new Float64Array(n);
  const diff = new Float64Array(n + 1);
  for (let k = 0; k < m; k++) {
    const L = clue[k];
    for (let i = 0; i + L <= n; i++) {
      if (!blockOK(i, k)) continue;
      const ways = G[i * W + k] * F[Math.min(i + L + 1, n) * W + k + 1];
      if (ways === 0) continue;
      diff[i] += ways; diff[i + L] -= ways;
    }
  }
  let acc = 0;
  for (let x = 0; x < n; x++) { acc += diff[x]; fill[x] = acc > COUNT_CAP ? COUNT_CAP : acc; }
  for (let x = 0; x < n; x++) {
    if (s[x] === FILLED) continue;
    let v = 0;
    for (let k = 0; k <= m; k++) v += G[x * W + k] * F[(x + 1) * W + k];
    // Or the block before x ends exactly at x, and x is its separator.
    for (let k = 1; k <= m; k++) {
      const i = x - clue[k - 1];
      if (i >= 0 && blockOK(i, k - 1)) v += G[i * W + k - 1] * F[(x + 1) * W + k];
    }
    empty[x] = v > COUNT_CAP ? COUNT_CAP : v;
  }
  const forced = new Int8Array(n);
  for (let x = 0; x < n; x++) {
    if (s[x] !== UNKNOWN) continue;
    if (fill[x] === 0) forced[x] = EMPTY;
    else if (empty[x] === 0) forced[x] = FILLED;
  }
  return { forced, total: F[0], fill, empty };
}

// A puzzle under work: the grid plus per-line cached solve results for branching.
class Puzzle {
  constructor(width, height, rows, cols) {
    this.w = width; this.h = height;
    this.rowClues = rows; this.colClues = cols;
    this.grid = new Int8Array(width * height);
    this.rowInfo = new Array(height).fill(null);
    this.colInfo = new Array(width).fill(null);
  }
  rowCells(r) { const o = new Int8Array(this.w); for (let c = 0; c < this.w; c++) o[c] = this.grid[r * this.w + c]; return o; }
  colCells(c) { const o = new Int8Array(this.h); for (let r = 0; r < this.h; r++) o[r] = this.grid[r * this.w + c]; return o; }
  // Propagate to a fixed point. Returns 'solved', 'stall', 'contradiction' or 'abort'
  // (the work budget ran out). budget.work counts line solves.
  propagate(budget) {
    const dirtyR = new Set(), dirtyC = new Set();
    for (let r = 0; r < this.h; r++) if (this.rowInfo[r] === null) dirtyR.add(r);
    for (let c = 0; c < this.w; c++) if (this.colInfo[c] === null) dirtyC.add(c);
    while (dirtyR.size || dirtyC.size) {
      while (dirtyR.size) {
        const r = dirtyR.values().next().value; dirtyR.delete(r);
        if (++budget.work > budget.workCap) return 'abort';
        const res = solveLine(this.rowCells(r), this.rowClues[r]);
        if (res === null) return 'contradiction';
        this.rowInfo[r] = res;
        for (let c = 0; c < this.w; c++) {
          if (res.forced[c] !== UNKNOWN && this.grid[r * this.w + c] === UNKNOWN) {
            this.grid[r * this.w + c] = res.forced[c];
            dirtyC.add(c);
          }
        }
      }
      while (dirtyC.size) {
        const c = dirtyC.values().next().value; dirtyC.delete(c);
        if (++budget.work > budget.workCap) return 'abort';
        const res = solveLine(this.colCells(c), this.colClues[c]);
        if (res === null) return 'contradiction';
        this.colInfo[c] = res;
        for (let r = 0; r < this.h; r++) {
          if (res.forced[r] !== UNKNOWN && this.grid[r * this.w + c] === UNKNOWN) {
            this.grid[r * this.w + c] = res.forced[r];
            dirtyR.add(r);
          }
        }
      }
    }
    for (let i = 0; i < this.grid.length; i++) if (this.grid[i] === UNKNOWN) return 'stall';
    return 'solved';
  }
  // Set one cell in place; the two lines through it lose their cached solves.
  setCell(r, c, value) {
    this.grid[r * this.w + c] = value;
    this.rowInfo[r] = null;
    this.colInfo[c] = null;
  }
  // A copy with one cell set; the two lines through it lose their cached solves.
  branch(r, c, value) {
    const p = new Puzzle(this.w, this.h, this.rowClues, this.colClues);
    p.grid.set(this.grid);
    p.rowInfo = this.rowInfo.slice();
    p.colInfo = this.colInfo.slice();
    p.grid[r * this.w + c] = value;
    p.rowInfo[r] = null;
    p.colInfo[c] = null;
    return p;
  }
  // A copy with a whole line assigned (a placement from placements()).
  branchLine(isRow, idx, line) {
    const p = new Puzzle(this.w, this.h, this.rowClues, this.colClues);
    p.grid.set(this.grid);
    p.rowInfo = this.rowInfo.slice();
    p.colInfo = this.colInfo.slice();
    if (isRow) {
      for (let c = 0; c < this.w; c++) { p.grid[idx * this.w + c] = line[c]; p.colInfo[c] = null; }
      p.rowInfo[idx] = null;
    } else {
      for (let r = 0; r < this.h; r++) { p.grid[r * this.w + idx] = line[r]; p.rowInfo[r] = null; }
      p.colInfo[idx] = null;
    }
    return p;
  }
  // The branch to try: the line with the fewest completions (more than one), and inside
  // it the unknown cell whose smaller side is largest (the most balanced split). The
  // first value tried is the one more completions use.
  pickBranch() {
    let line = null;
    for (let r = 0; r < this.h; r++) { const i = this.rowInfo[r]; if (i && i.total > 1 && (line === null || i.total < line.info.total)) line = { info: i, isRow: true, idx: r }; }
    for (let c = 0; c < this.w; c++) { const i = this.colInfo[c]; if (i && i.total > 1 && (line === null || i.total < line.info.total)) line = { info: i, isRow: false, idx: c }; }
    if (line === null) return null;
    let bx = -1, blo = -1;
    for (let x = 0; x < line.info.fill.length; x++) {
      const cell = line.isRow ? this.grid[line.idx * this.w + x] : this.grid[x * this.w + line.idx];
      if (cell !== UNKNOWN) continue;
      const lo = Math.min(line.info.fill[x], line.info.empty[x]);
      if (lo > blo) { blo = lo; bx = x; }
    }
    const first = line.info.fill[bx] >= line.info.empty[bx] ? FILLED : EMPTY;
    return { r: line.isRow ? line.idx : bx, c: line.isRow ? bx : line.idx, first, second: first === FILLED ? EMPTY : FILLED, isRow: line.isRow, idx: line.idx, total: line.info.total };
  }
}

// Enumerate a line's completions (full assignments) consistent with s and clue, up to cap.
function placements(s, clue, cap) {
  const n = s.length, m = clue.length;
  const pE = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) pE[i + 1] = pE[i] + (s[i] === EMPTY ? 1 : 0);
  const blockOK = (i, k) => { const L = clue[k]; return i + L <= n && pE[i + L] - pE[i] === 0 && (i + L === n || s[i + L] !== FILLED); };
  const F = [];
  for (let i = 0; i <= n; i++) F.push(new Uint8Array(m + 1));
  F[n][m] = 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let k = 0; k <= m; k++) {
      let v = 0;
      if (s[i] !== FILLED && F[i + 1][k]) v = 1;
      if (k < m && blockOK(i, k) && F[Math.min(i + clue[k] + 1, n)][k + 1]) v = 1;
      F[i][k] = v;
    }
  }
  const out = [], cur = new Int8Array(n);
  const rec = (i, k) => {
    if (out.length >= cap) return;
    if (k === m) {
      for (let x = i; x < n; x++) { if (s[x] === FILLED) return; cur[x] = EMPTY; }
      out.push(cur.slice());
      return;
    }
    if (i >= n) return;
    if (s[i] !== FILLED && F[i + 1][k]) { cur[i] = EMPTY; rec(i + 1, k); }
    if (blockOK(i, k) && F[Math.min(i + clue[k] + 1, n)][k + 1]) {
      const L = clue[k];
      for (let x = i; x < i + L; x++) cur[x] = FILLED;
      if (i + L < n) cur[i + L] = EMPTY;
      rec(Math.min(i + L + 1, n), k + 1);
      for (let x = i; x < i + L; x++) cur[x] = UNKNOWN;
    }
  };
  if (F[0][0]) rec(0, 0);
  return out;
}

// Depth-first search: propagate, then branch — on every placement of the most
// constrained line when it has few completions, else on its best cell. Budgets count
// work (branch attempts and line solves), never the clock.
function search(p, budget) {
  const st = p.propagate(budget);
  if (st !== 'stall') return st === 'solved' ? p : null;
  const b = p.pickBranch();
  if (b === null) return null;
  if (b.total <= 40) {
    const s = b.isRow ? p.rowCells(b.idx) : p.colCells(b.idx);
    const clue = b.isRow ? p.rowClues[b.idx] : p.colClues[b.idx];
    for (const line of placements(s, clue, 40)) {
      if (budget.nodes <= 0 || budget.work > budget.workCap) return null;
      budget.nodes--;
      const got = search(p.branchLine(b.isRow, b.idx, line), budget);
      if (got !== null) return got;
    }
    return null;
  }
  for (const v of [b.first, b.second]) {
    if (budget.nodes <= 0 || budget.work > budget.workCap) return null;
    budget.nodes--;
    const got = search(p.branch(b.r, b.c, v), budget);
    if (got !== null) return got;
  }
  return null;
}

function parsePuzzle(text) {
  const lines = text.split('\n');
  const [w, h] = lines[0].split(' ').map(Number);
  const clue = (s) => { const t = s.trim(); return t === '' || t === '0' ? [] : t.split(/\s+/).map(Number); };
  const rows = [], cols = [];
  for (let r = 0; r < h; r++) rows.push(clue(lines[1 + r]));
  for (let c = 0; c < w; c++) cols.push(clue(lines[1 + h + c]));
  return { w, h, rows, cols };
}

// Check a grid (UNKNOWN/FILLED/EMPTY) against every clue; a final safety net.
function verify(grid, w, h, rowClues, colClues) {
  const runs = (get, n) => { const o = []; let run = 0; for (let i = 0; i < n; i++) { if (get(i) === FILLED) run++; else if (run) { o.push(run); run = 0; } } if (run) o.push(run); return o; };
  const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let r = 0; r < h; r++) if (!eq(runs((c) => grid[r * w + c], w), rowClues[r])) return false;
  for (let c = 0; c < w; c++) if (!eq(runs((r) => grid[r * w + c], h), colClues[c])) return false;
  return true;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input', OP = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
let spent = 0; // line solves spent across the set; guards the total wall budget
for (const id of readdirSync(I).sort()) {
  const { w, h, rows, cols } = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const root = new Puzzle(w, h, rows, cols);
  // Budgets by puzzle size (instances arrive smallest first). A mid-size puzzle that
  // search can crack may need ~160k line solves (measured), so that tier keeps its
  // budget. The four largest tiers are beyond this search (measured: root propagation
  // settles almost nothing and no shallow search came close), so they get root
  // propagation only and the propagated fallback — spending search nodes there only
  // burned wall time. Total work is thereby hard-bounded (~445k line solves worst
  // case), which keeps the whole set well inside the 60 s wall even on a slow host;
  // the first version of this entry, with a costlier line solve and search budget on
  // the large tiers, overran the wall in grading and scored nothing.
  const cells = w * h;
  const budget = spent > 450000
    ? { nodes: 50, work: 0, workCap: 3000 }
    : cells <= 900
      ? { nodes: 4000, work: 0, workCap: 40000 }
      : cells <= 2500
        ? { nodes: 20000, work: 0, workCap: 170000 }
        : { nodes: 0, work: 0, workCap: 6000 };
  const solved = search(root, budget);
  spent += budget.work;
  const g = (solved ?? root).grid; // on budget exhaustion the propagated partial grid is the fallback
  if (solved !== null && !verify(g, w, h, rows, cols)) throw new Error(id + ': internal error, solution does not verify');
  let out = '';
  for (let r = 0; r < h; r++) { for (let c = 0; c < w; c++) out += g[r * w + c] === FILLED ? '#' : '.'; out += '\n'; }
  mkdirSync(join(OP, id), { recursive: true });
  writeFileSync(join(OP, id, 'solution.txt'), out);
}
