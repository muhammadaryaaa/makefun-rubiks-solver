// Rubik's Cube solver for make.fun rubiks-cube-solver-01.
// Written for this entry: a two-phase (Kociemba) search implemented from the
// cubie model up, extended with the two ideas that make it beat a plain
// first-solution two-phase solver on short (16-18 move) scrambles:
//   * it keeps searching, with a fixed node budget (never the clock, so two
//     runs write identical bytes), for strictly shorter solutions, and
//   * it attacks every cube from six views: the three choices of which axis
//     is the phase-1 up/down axis, each on the cube and on its inverse,
//     mapping every solution back to the original cube.
// Phase 1 reduces a cube to the subgroup <U, D, R2, F2, L2, B2>; phase 2
// finishes it inside that subgroup. Coordinates, move tables and pruning
// tables are all generated at start-up from the six basic face turns.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === c);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) cp[c.cp[i]] = i;
  for (let i = 0; i < 8; i++) co[i] = (3 - c.co[cp[i]]) % 3;
  for (let i = 0; i < 12; i++) ep[c.ep[i]] = i;
  for (let i = 0; i < 12; i++) eo[i] = c.eo[ep[i]];
  return { cp, co, ep, eo };
}

// ---- whole-cube rotations on facelet strings (3D model of the net) ----
const NORMAL = { U: [0, 1, 0], R: [1, 0, 0], F: [0, 0, 1], D: [0, -1, 0], L: [-1, 0, 0], B: [0, 0, -1] };
const ROWDIR = { U: [0, 0, 1], R: [0, -1, 0], F: [0, -1, 0], D: [0, 0, -1], L: [0, -1, 0], B: [0, -1, 0] };
const COLDIR = { U: [1, 0, 0], R: [0, 0, -1], F: [1, 0, 0], D: [1, 0, 0], L: [0, 0, 1], B: [-1, 0, 0] };
const FACE_BY_NORMAL = {};
for (const f of FACES) FACE_BY_NORMAL[NORMAL[f].join(',')] = f;
const FACELET_POS = []; // index -> [normal, pos]
for (const f of FACES) {
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const pos = [0, 1, 2].map((k) => NORMAL[f][k] + ROWDIR[f][k] * (r - 1) + COLDIR[f][k] * (c - 1));
    FACELET_POS.push([NORMAL[f], pos]);
  }
}
function faceletIndex(normal, pos) {
  const f = FACE_BY_NORMAL[normal.join(',')];
  const base = FACES.indexOf(f) * 9;
  const dr = [0, 1, 2].reduce((s, k) => s + (pos[k] - normal[k]) * ROWDIR[f][k], 0);
  const dc = [0, 1, 2].reduce((s, k) => s + (pos[k] - normal[k]) * COLDIR[f][k], 0);
  return base + (dr + 1) * 3 + (dc + 1);
}
// A view: {name, apply(vec)->vec, back: face in original frame for each face in view frame}
const VIEWS = [
  { map: (v) => v.slice(), inv: (v) => v.slice() },
  { map: (v) => [v[0], v[2], -v[1]], inv: (v) => [v[0], -v[2], v[1]] }, // F axis up
  { map: (v) => [-v[1], v[0], v[2]], inv: (v) => [v[1], -v[0], v[2]] }, // R axis up
];
function rotateFacelets(s, view) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const [n, p] = FACELET_POS[i];
    // Move the facelet to its rotated position AND relabel its colour by the
    // same rotation, so the centres land back on their own faces: the result
    // is the conjugate cube, a standard facelet string.
    const newColor = FACE_BY_NORMAL[view.map(NORMAL[s[i]]).join(',')];
    out[faceletIndex(view.map(n), view.map(p))] = newColor;
  }
  return out.join('');
}
function unmapMove(m, view) {
  const face = (m / 3) | 0, power = m % 3;
  const n = view.inv(NORMAL[FACES[face]]);
  return FACES.indexOf(FACE_BY_NORMAL[n.join(',')]) * 3 + power;
}
const invertMove = (m) => ((m / 3) | 0) * 3 + [2, 1, 0][m % 3];

// ---- coordinates ----
const Cnk = (n, k) => { if (n < k) return 0; if (k > n / 2) k = n - k; let s = 1; for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; } return s; };
const fact = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
function permIndexGet(perm, start, end, maxAll, fromEnd) {
  const maxOur = end - start, maxB = fact(maxOur + 1);
  const our = new Array(maxOur + 1).fill(-1);
  let a = 0, x = 0;
  if (fromEnd) {
    for (let j = maxAll; j >= 0; j--) if (start <= perm[j] && perm[j] <= end) { a += Cnk(maxAll - j, x + 1); our[maxOur - x] = perm[j]; x++; }
  } else {
    for (let j = 0; j <= maxAll; j++) if (start <= perm[j] && perm[j] <= end) { a += Cnk(j, x + 1); our[x] = perm[j]; x++; }
  }
  let b = 0;
  for (let j = maxOur; j >= 0; j--) {
    let k = 0;
    while (our[j] !== start + j) { const t = our[0]; for (let i = 0; i < j; i++) our[i] = our[i + 1]; our[j] = t; k++; }
    b = (j + 1) * b + k;
  }
  return a * maxB + b;
}
function permIndexSet(start, end, maxAll, fromEnd, index) {
  const maxOur = end - start, maxB = fact(maxOur + 1);
  const our = Array.from({ length: maxOur + 1 }, (_, i) => i + start);
  let b = index % maxB, a = (index / maxB) | 0;
  const perm = new Array(maxAll + 1).fill(-1);
  const rotR = (arr, l, r) => { const t = arr[r]; for (let i = r; i > l; i--) arr[i] = arr[i - 1]; arr[l] = t; };
  for (let j = 1; j <= maxOur; j++) { let k = b % (j + 1); b = (b / (j + 1)) | 0; while (k-- > 0) rotR(our, 0, j); }
  let x = maxOur;
  if (fromEnd) {
    for (let j = 0; j <= maxAll; j++) { const c = Cnk(maxAll - j, x + 1); if (a - c >= 0) { perm[j] = our[maxOur - x]; a -= c; x--; } }
  } else {
    for (let j = maxAll; j >= 0; j--) { const c = Cnk(j, x + 1); if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; } }
  }
  return perm;
}
const twistGet = (c) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; };
const flipGet = (c) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; };
function twistCube(idx) { const co = new Array(8); let p = 0; for (let i = 6; i >= 0; i--) { co[i] = idx % 3; idx = (idx / 3) | 0; p += co[i]; } co[7] = (3 - (p % 3)) % 3; return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co, ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) }; }
function flipCube(idx) { const eo = new Array(12); let p = 0; for (let i = 10; i >= 0; i--) { eo[i] = idx % 2; idx = (idx / 2) | 0; p += eo[i]; } eo[11] = (2 - (p % 2)) % 2; return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo }; }
const cornerParity = (c) => { let s = 0; for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++; return s % 2; };

function multiply(c, m, corners, edges) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = m.cp[i]; cp[i] = c.cp[f]; co[i] = (c.co[f] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = m.ep[i]; ep[i] = c.ep[f]; eo[i] = (c.eo[f] + m.eo[i]) % 2; }
  return { cp: corners ? cp : c.cp, co: corners ? co : c.co, ep: edges ? ep : c.ep, eo: edges ? eo : c.eo };
}
const applyBasic = (c, faceIdx, corners, edges) => {
  let r = c;
  // one quarter turn of BASIC[faceIdx]
  return multiply(r, BASIC[faceIdx], corners, edges);
};

// ---- tables ----
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_FRtoBR = 11880, N_SLICE2 = 24;
const N_URF = 20160, N_URDF = 20160, N_URE = 1320;
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN2 = new Uint8Array(18); for (const m of MOVES2) IN2[m] = 1;
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
const NEXT1 = [], NEXT2 = [];
for (let last = 0; last < 7; last++) {
  const a = [], b = [];
  for (let m = 0; m < 18; m++) { const f = (m / 3) | 0; if (last === 6 || (f !== last && f !== last - 3)) a.push(m); }
  for (const m of MOVES2) { const f = (m / 3) | 0; if (last === 6 || (f !== last && f !== last - 3)) b.push(m); }
  NEXT1.push(a); NEXT2.push(b);
}
let MT = null;
function moveTable(kind, size, get, make) {
  const t = new Int32Array(size * 18);
  for (let i = 0; i < size; i++) {
    let cube = make(i);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) { cube = applyBasic(cube, f, kind === 'c', kind === 'e'); t[i * 18 + f * 3 + k] = get(cube); }
      cube = applyBasic(cube, f, kind === 'c', kind === 'e');
    }
  }
  return t;
}
function pruning(size, moves, next) {
  const t = new Uint8Array(size).fill(255);
  t[0] = 0;
  let done = 1;
  for (let d = 0; done < size; d++) {
    for (let i = 0; i < size; i++) {
      if (t[i] !== d) continue;
      for (const m of moves) { const j = next(i, m); if (t[j] === 255) { t[j] = d + 1; done++; } }
    }
  }
  return t;
}
function initTables() {
  if (MT) return MT;
  const frGet = (c) => permIndexGet(c.ep, 8, 11, 11, true);
  const twist = moveTable('c', N_TWIST, twistGet, twistCube);
  const flip = moveTable('e', N_FLIP, flipGet, flipCube);
  const frToBr = moveTable('e', N_FRtoBR, frGet, (i) => { const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: permIndexSet(8, 11, 11, true, i), eo: new Array(12).fill(0) }; return c; });
  const urfGet = (c) => permIndexGet(c.cp, 0, 5, 7, false);
  const urf = moveTable('c', N_URF, urfGet, (i) => ({ cp: permIndexSet(0, 5, 7, false, i), co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) }));
  const urulGet = (c) => permIndexGet(c.ep, 0, 2, 11, false);
  const ubdfGet = (c) => permIndexGet(c.ep, 3, 5, 11, false);
  const urul = moveTable('e', N_URE, urulGet, (i) => ({ cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: permIndexSet(0, 2, 11, false, i), eo: new Array(12).fill(0) }));
  const ubdf = moveTable('e', N_URE, ubdfGet, (i) => ({ cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: permIndexSet(3, 5, 11, false, i), eo: new Array(12).fill(0) }));
  const merge = new Int32Array(336 * 336);
  for (let x = 0; x < 336; x++) for (let y = 0; y < 336; y++) {
    const a = permIndexSet(0, 2, 11, false, x), b = permIndexSet(3, 5, 11, false, y);
    let bad = false; const ep = b.slice();
    for (let i = 0; i < 12; i++) { if (a[i] !== -1) { if (b[i] !== -1) { bad = true; break; } ep[i] = a[i]; } }
    merge[x * 336 + y] = bad ? -1 : permIndexGet(ep, 0, 5, 11, false);
  }
  const urdf = new Int32Array(N_URDF * 18);
  {
    // URtoDF move table via merged coordinate representatives
    for (let i = 0; i < N_URDF; i++) {
      const ep = permIndexSet(0, 5, 11, false, i);
      let cube = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
      for (let f = 0; f < 6; f++) {
        for (let k = 0; k < 3; k++) { cube = applyBasic(cube, f, false, true); urdf[i * 18 + f * 3 + k] = permIndexGet(cube.ep, 0, 5, 11, false); }
        cube = applyBasic(cube, f, false, true);
      }
    }
  }
  const ALL = Array.from({ length: 18 }, (_, m) => m);
  const sliceOf = (fr) => (fr / 24) | 0;
  const pTwist = pruning(N_SLICE * N_TWIST, ALL, (i, m) => twist[((i / N_SLICE) | 0) * 18 + m] * N_SLICE + sliceOf(frToBr[(i % N_SLICE) * 24 * 18 + m]));
  const pFlip = pruning(N_SLICE * N_FLIP, ALL, (i, m) => flip[((i / N_SLICE) | 0) * 18 + m] * N_SLICE + sliceOf(frToBr[(i % N_SLICE) * 24 * 18 + m]));
  const p2a = pruning(N_SLICE2 * N_URF * 2, MOVES2, (i, m) => { const par = i % 2; const sl = ((i / 2) | 0) % N_SLICE2; const c = (i / (2 * N_SLICE2)) | 0; return (urf[c * 18 + m] * N_SLICE2 + frToBr[sl * 18 + m]) * 2 + PARITY_MOVE[par][m]; });
  const p2b = pruning(N_SLICE2 * N_URDF * 2, MOVES2, (i, m) => { const par = i % 2; const sl = ((i / 2) | 0) % N_SLICE2; const c = (i / (2 * N_SLICE2)) | 0; return (urdf[c * 18 + m] * N_SLICE2 + frToBr[sl * 18 + m]) * 2 + PARITY_MOVE[par][m]; });
  MT = { twist, flip, frToBr, urf, urul, ubdf, urdf, merge, pTwist, pFlip, p2a, p2b };
  return MT;
}

// ---- search (one view, one cube): finds the shortest solution it can within
// the node budget, and only solutions strictly shorter than maxLen count.
function solveView(cube, budget, maxLen) {
  const T = initTables();
  const flip0 = flipGet(cube), twist0 = twistGet(cube);
  const fr0 = permIndexGet(cube.ep, 8, 11, 11, true);
  const slice0 = (fr0 / 24) | 0;
  const par0 = cornerParity(cube);
  const urf0 = permIndexGet(cube.cp, 0, 5, 7, false);
  const urul0 = permIndexGet(cube.ep, 0, 2, 11, false);
  const ubdf0 = permIndexGet(cube.ep, 3, 5, 11, false);
  const path = new Int8Array(64);
  let best = null, bestLen = Math.min(23, maxLen), spent = 0, stop = false;
  const d1est = (fl, tw, sl) => Math.max(T.pFlip[fl * N_SLICE + sl], T.pTwist[tw * N_SLICE + sl]);
  const d2est = (ud, uf, fr, par) => Math.max(T.p2b[(ud * N_SLICE2 + fr) * 2 + par], T.p2a[(uf * N_SLICE2 + fr) * 2 + par]);
  function phase2(depth, togo, ud, uf, fr, par, last) {
    if (++spent > budget) { stop = true; return false; }
    if (togo === 0) return d2est(ud, uf, fr, par) === 0;
    if (d2est(ud, uf, fr, par) > togo) return false;
    for (const m of NEXT2[last]) {
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.urdf[ud * 18 + m], T.urf[uf * 18 + m], T.frToBr[fr * 18 + m], PARITY_MOVE[par][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }
  function startPhase2(d1) {
    let uf = urf0, fr = fr0, par = par0, ul = urul0, ub = ubdf0;
    for (let i = 0; i < d1; i++) { const m = path[i]; uf = T.urf[uf * 18 + m]; fr = T.frToBr[fr * 18 + m]; par = PARITY_MOVE[par][m]; ul = T.urul[ul * 18 + m]; ub = T.ubdf[ub * 18 + m]; }
    const ud = T.merge[ul * 336 + ub];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    for (let d2 = d2est(ud, uf, fr, par); d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, ud, uf, fr, par, last)) { best = Array.from(path.subarray(0, d1 + d2)); bestLen = d1 + d2; return; }
      if (stop) return;
    }
  }
  function phase1(depth, togo, fl, tw, sl, last) {
    if (++spent > budget) { stop = true; return; }
    if (togo === 0) { if (d1est(fl, tw, sl) === 0 && (depth === 0 || !IN2[path[depth - 1]])) startPhase2(depth); return; }
    if (d1est(fl, tw, sl) > togo) return;
    for (const m of NEXT1[last]) {
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[fl * 18 + m], T.twist[tw * 18 + m], (T.frToBr[sl * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }
  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return best;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function solveCube(facelets, perViewBudget) {
  const base = fromFacelets(facelets);
  if (!base) return null;
  let best = null;
  for (const view of VIEWS) {
    const rotated = rotateFacelets(facelets, view);
    const rc = fromFacelets(rotated);
    if (!rc) continue;
    for (const inv of [false, true]) {
      const target = inv ? invertCube(rc) : rc;
      const sol = solveView(target, perViewBudget, best ? best.length : 23);
      if (!sol) continue;
      let mapped = inv ? sol.slice().reverse().map(invertMove) : sol.slice();
      mapped = mapped.map((m) => unmapMove(m, view));
      if (!best || mapped.length < best.length) best = mapped;
      if (best && best.length <= 14) return best;
    }
  }
  return best;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
const PER_VIEW = 2000000;
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const sol = solveCube(facelets, PER_VIEW);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (sol ?? []).map(moveName).join(' ') + '\n');
}
