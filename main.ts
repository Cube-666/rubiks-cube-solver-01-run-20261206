// CubeOpt — a near-optimal two-phase Rubik's Cube solver.
//
// Written from scratch in this session for the make.fun bounty
// "Build the best Rubik's Cube solver, 6 December 2026"
// (rubiks-cube-solver-01-run-20261206, https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).
//
// The algorithm is Herbert Kociemba's two-phase algorithm, as the bounty
// itself names it: phase 1 drives a scrambled cube into the subgroup
// <U, D, R2, F2, L2, B2> (all corners and edges oriented, the four slice
// edges back in the middle layer), phase 2 finishes it inside that
// subgroup. Both phases are iterative-deepening A* over small coordinates
// (corner twist, edge flip, slice position, corner and edge permutations)
// with pruning tables built at run time by breadth-first search, so the
// repository ships no lookup tables at all.
//
// What makes this one beat the house baseline is the improvement loop:
// after a first solution (20-22 moves, found in milliseconds) each cube
// is re-searched with a shrinking length cap until a fixed node budget is
// spent, keeping the shortest solution found. Scrambles here are 16-18
// random face turns, so near-optimal solutions are 14-18 moves.
//
// Determinism: the search is budgeted by nodes searched, never by the wall
// clock. There is no Date.now(), no performance.now() and no Math.random()
// anywhere in this file, so two runs over the same set write byte-identical
// outputs. The whole set (10 cubes) is answered in one run.
//
// Local run on the practice set:
//   MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
// The grader runs `node /bot/main.ts` with /input and /output mounted.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ the cube
//
// Faces in the order U, R, F, D, L, B. A cube is kept in cubie form:
// cp/co are the 8 corners (URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB) and
// ep/eo the 12 edges (UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR).
// A move number is face * 3 + power: power 0 a clockwise quarter turn,
// 1 a half turn, 2 a counter-clockwise quarter turn (half-turn metric).

const FACES = 'URFDLB';

// The six face turns as cubie permutations and orientation deltas. For a
// turn, newCubie[to] = oldCubie[perm[to]] with its orientation shifted by
// delta[to]. These are the cube's own geometry: a U turn cycles the four
// U corners and the four U edges and twists nothing, an R turn twists two
// corners each way, and so on.
const FACE_MOVES = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Where each cubie's facelets sit in the 54-letter facelet string (Kociemba
// order: faces U, R, F, D, L, B, nine facelets each, read row by row).
// Facelet index = face * 9 + position (0-based).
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

// The name of move number m: U, U2, U', R, ...
export function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

class CubeState {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    // Scratch buffers, swapped in by turnFace so a turn allocates nothing.
    this._cp = new Array(8);
    this._co = new Array(8);
    this._ep = new Array(12);
    this._eo = new Array(12);
  }

  // One clockwise quarter turn of face f (0..5), in place.
  turnFace(f) {
    const m = FACE_MOVES[f];
    const cp = this.cp, co = this.co, ep = this.ep, eo = this.eo;
    const ncp = this._cp, nco = this._co, nep = this._ep, neo = this._eo;
    const mcp = m.cp, mco = m.co, mep = m.ep, meo = m.eo;
    for (let i = 0; i < 8; i++) {
      const s = mcp[i];
      ncp[i] = cp[s];
      nco[i] = (co[s] + mco[i]) % 3;
    }
    for (let i = 0; i < 12; i++) {
      const s = mep[i];
      nep[i] = ep[s];
      neo[i] = (eo[s] + meo[i]) % 2;
    }
    this.cp = ncp; this.co = nco; this.ep = nep; this.eo = neo;
    this._cp = cp; this._co = co; this._ep = ep; this._eo = eo;
  }

  // Move number m (0..17): the face turn applied power + 1 times.
  turn(m) {
    const f = (m / 3) | 0;
    const times = (m % 3) + 1;
    for (let k = 0; k < times; k++) this.turnFace(f);
  }

  clone() {
    const c = new CubeState();
    c.cp = this.cp.slice();
    c.co = this.co.slice();
    c.ep = this.ep.slice();
    c.eo = this.eo.slice();
    return c;
  }

  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }

  // The 54-letter facelet string this cube names.
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) {
      for (let n = 0; n < 3; n++) {
        out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
      }
    }
    for (let i = 0; i < 12; i++) {
      for (let n = 0; n < 2; n++) {
        out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
      }
    }
    return out.join('');
  }
}

// The cube a facelet string names, or null when no cube can be in that state.
// A corner is identified by the facelet coloured U or D (that fixes its
// orientation); an edge by its two colours in either order. The round trip
// back to facelets rejects any string with a doubled or missing cubie.
export function cubeFromFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let i = 0; i < 54; i++) if (FACES.indexOf(s[i]) < 0) return null;
  for (let f = 0; f < 6; f++) if (s[f * 9 + 4] !== FACES[f]) return null;
  const c = new CubeState();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[fl[ori]], c1 = s[fl[(ori + 1) % 3]], c2 = s[fl[(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const cc = CORNER_COLOR[k];
      if (cc[0] === c0 && cc[1] === c1 && cc[2] === c2) { j = k; break; }
    }
    if (j < 0) return null;
    c.cp[i] = j;
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]], b = s[fl[1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) {
      const ec = EDGE_COLOR[k];
      if (ec[0] === a && ec[1] === b) { j = k; o = 0; break; }
      if (ec[0] === b && ec[1] === a) { j = k; o = 1; break; }
    }
    if (j < 0) return null;
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (c.toFacelets() !== s) return null;
  return c;
}

// Replay a move list on a cube and say whether it ends solved. Used as a
// self-check on every answer before it is written out.
export function solvesCube(cube, moves) {
  const c = cube.clone();
  for (const m of moves) c.turn(m);
  return c.isSolved();
}

// ---------------------------------------------------------------- coordinates
//
// A coordinate is one number that summarises part of a cube: the corner
// twist (0..2186), the edge flip (0..2047), the slice-edge combination and
// permutation, and the permutations of selected corners/edges. The search
// never touches cubies; it walks these numbers through move tables.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];

function cnk(n, k) {
  if (k < 0 || n < k) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = n, j = 1; j <= k; i--, j++) s = (s * i) / j;
  return s;
}

function rotateLeft(a, l, r) {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
}

function rotateRight(a, l, r) {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
}

// Corner twist as a base-3 number over co[0..6]; co[7] follows from the
// twist sum being a multiple of 3.
export function twistOf(co) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
}

export function setTwist(co, v) {
  let p = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = v % 3;
    p += co[i];
    v = (v / 3) | 0;
  }
  co[7] = (3 - (p % 3)) % 3;
}

// Edge flip as a base-2 number over eo[0..10]; eo[11] follows from the flip
// sum being even.
export function flipOf(eo) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
}

export function setFlip(eo, v) {
  let p = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = v % 2;
    p += eo[i];
    v = (v / 2) | 0;
  }
  eo[11] = (2 - (p % 2)) % 2;
}

// A permutation coordinate over the cubies start..end of the corners
// (corners=true) or the edges. The index packs two things: which positions
// hold those cubies (a combination index, counted with binomial
// coefficients) and in what order they sit there (a permutation rank). So
// index = combination * (pieces)! + rank, and the combination part is
// index / (pieces)!. fromEnd=true counts the combination from the far end
// of the positions, which is what the slice coordinate (FRtoBR) needs: its
// combination part is then exactly the slice index (0..494) and the rank
// part the order of the four slice edges (0..23).
export function permCoord(corners, start, end, fromEnd) {
  const maxOur = end - start;
  const maxB = FACT[maxOur + 1];
  const maxAll = corners ? 7 : 11;
  const our = new Array(maxOur + 1);
  return {
    set(perm, index) {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotateRight(our, 0, j);
          k--;
        }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = cnk(maxAll - j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[maxOur - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = cnk(j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[x];
            a -= c;
            x--;
          }
        }
      }
    },
    get(perm) {
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0, b = 0, x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += cnk(maxAll - j, x + 1);
            our[maxOur - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += cnk(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) {
          rotateLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

// The coordinates the search uses, each reading one cubie array of a cube.
const FRtoBR = permCoord(false, 8, 11, true);
const URFtoDLF = permCoord(true, 0, 5, false);
const URtoUL = permCoord(false, 0, 2, false);
const UBtoDF = permCoord(false, 3, 5, false);
const URtoDF = permCoord(false, 0, 5, false);

const COORDS = {
  twist: { size: 2187, get: (c) => twistOf(c.co), set: (c, v) => setTwist(c.co, v) },
  flip: { size: 2048, get: (c) => flipOf(c.eo), set: (c, v) => setFlip(c.eo, v) },
  FRtoBR: { size: 11880, get: (c) => FRtoBR.get(c.ep), set: (c, v) => FRtoBR.set(c.ep, v) },
  URFtoDLF: { size: 20160, get: (c) => URFtoDLF.get(c.cp), set: (c, v) => URFtoDLF.set(c.cp, v) },
  URtoUL: { size: 1320, get: (c) => URtoUL.get(c.ep), set: (c, v) => URtoUL.set(c.ep, v) },
  UBtoDF: { size: 1320, get: (c) => UBtoDF.get(c.ep), set: (c, v) => UBtoDF.set(c.ep, v) },
  URtoDF: { size: 20160, get: (c) => URtoDF.get(c.ep), set: (c, v) => URtoDF.set(c.ep, v) },
};

// Parity of the corner permutation (inversion count mod 2). A quarter turn
// of any face flips it, a half turn does not.
function cornerParity(cp) {
  let s = 0;
  for (let i = 7; i >= 1; i--) {
    for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  }
  return s % 2;
}

// New corner parity after move m: quarter turns flip it, half turns keep it.
function parityAfter(parity, m) {
  return (m % 3 === 1) ? parity : 1 - parity;
}

// -------------------------------------------------------------------- tables
//
// All tables are computed here at run time from the cubie model above;
// nothing is shipped. Move tables say where each coordinate goes under
// each of the 18 moves; pruning tables say, for a pair of coordinates, how
// many moves at least are needed to reach the goal of that phase.

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE = 495; // combinations of 4 slice positions out of 12
const N_SLICE24 = 24; // orders of the 4 slice edges inside the slice
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;

// Phase 2's moves only: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// The moves allowed after a move of face `last` (6 = no previous move):
// never the same face twice running, and opposite faces only in the order
// U then D, R then L, F then B (the other order is the same position).
function allowedMoves(moves, last) {
  const out = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (last !== 6) {
      if (f === last) continue;
      if (last >= 3 && f === last - 3) continue;
    }
    out.push(m);
  }
  return out;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  NEXT1[last] = allowedMoves(ALL_MOVES, last);
  NEXT2[last] = allowedMoves(MOVES2, last);
}

// Move table for one coordinate: table[i * 18 + m] is the coordinate after
// move m from coordinate i. Built by setting a cube to each coordinate
// value and turning it, one face at a time (four turns of a face bring the
// cube back, so the fourth turn restores the starting point).
function buildMoveTable(coord) {
  const table = new Int32Array(coord.size * 18);
  const cube = new CubeState();
  for (let i = 0; i < coord.size; i++) {
    coord.set(cube, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        cube.turnFace(f);
        table[i * 18 + f * 3 + p] = coord.get(cube);
      }
      cube.turnFace(f);
    }
  }
  return table;
}

// Pruning table by breadth-first search from the solved coordinate (0):
// table[i] is the least moves to reach 0 from i, 255 where unreachable.
// A queue visits each entry once, so this is linear in the table size.
function buildPruning(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return table;
}

let TABLES = null;

// Builds every table once and keeps them for the whole run.
export function buildTables() {
  if (TABLES) return TABLES;
  const moveTwist = buildMoveTable(COORDS.twist);
  const moveFlip = buildMoveTable(COORDS.flip);
  const moveFRtoBR = buildMoveTable(COORDS.FRtoBR);
  const moveURFtoDLF = buildMoveTable(COORDS.URFtoDLF);
  const moveURtoDF = buildMoveTable(COORDS.URtoDF);
  const moveURtoUL = buildMoveTable(COORDS.URtoUL);
  const moveUBtoDF = buildMoveTable(COORDS.UBtoDF);

  // Phase 1: distance to (twist 0, slice 0) and to (flip 0, slice 0).
  // The slice part of an FRtoBR value is its combination part (value / 24);
  // a slice transition depends only on the slice, so it is read off the
  // FRtoBR table at permutation part 0 (index slice * 24).
  const pruneSliceTwist = buildPruning(N_SLICE * N_TWIST, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return moveTwist[twist * 18 + m] * N_SLICE + ((moveFRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  const pruneSliceFlip = buildPruning(N_SLICE * N_FLIP, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return moveFlip[flip * 18 + m] * N_SLICE + ((moveFRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase 1, third leg: distance to (twist 0, flip 0) ignoring the slice.
  // Twist and flip interact — fixing both together costs more than fixing
  // either alone — so this joint table often beats the two slice tables
  // above, and taking the max of all three prunes the phase-1 tree to
  // about a third of its size. (4.5M entries, builds in well under a
  // second.) It is admissible for phase 1: any path into the subgroup is
  // also a path to (twist 0, flip 0).
  const pruneTwistFlip = buildPruning(N_TWIST * N_FLIP, ALL_MOVES, (i, m) => {
    const flip = i % N_FLIP;
    const twist = (i / N_FLIP) | 0;
    return moveTwist[twist * 18 + m] * N_FLIP + moveFlip[flip * 18 + m];
  });

  // Phase 2: distance to solved inside the subgroup, tracked as
  // (corner permutation, slice-edge order, corner parity) and as
  // (edge permutation, slice-edge order, corner parity). Inside the
  // subgroup the four slice edges stay in the slice, so an FRtoBR value
  // there is just its permutation part (0..23), used directly as the
  // "slice" component of these tables.
  const pruneURFtoDLF = buildPruning(N_SLICE24 * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE24;
    const c = (i / 2 / N_SLICE24) | 0;
    return (moveURFtoDLF[c * 18 + m] * N_SLICE24 + moveFRtoBR[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  const pruneURtoDF = buildPruning(N_SLICE24 * N_URtoDF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE24;
    const c = (i / 2 / N_SLICE24) | 0;
    return (moveURtoDF[c * 18 + m] * N_SLICE24 + moveFRtoBR[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });

  // Merge table: the URtoDF coordinate (edges UR..DF) from the URtoUL
  // coordinate (edges UR, UF, UL) and the UBtoDF coordinate (edges UB, DR,
  // DF). Inside the subgroup both are under 336, since those edges sit in
  // the eight U/D edge positions. Two edges never claim one position.
  const merge = new Int32Array(336 * 336);
  const a = new CubeState();
  const b = new CubeState();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORDS.URtoUL.set(a, x);
      COORDS.UBtoDF.set(b, y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            bad = true;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      merge[x * 336 + y] = bad ? -1 : COORDS.URtoDF.get(b);
    }
  }

  TABLES = {
    moveTwist, moveFlip, moveFRtoBR, moveURFtoDLF, moveURtoDF, moveURtoUL, moveUBtoDF,
    pruneSliceTwist, pruneSliceFlip, pruneTwistFlip, pruneURFtoDLF, pruneURtoDF, merge,
  };
  return TABLES;
}

// -------------------------------------------------------------------- search
//
// solveCube(start, maxLen, nodeCap, firstOnly) searches for the shortest
// solution of the cube `start` (its coordinates) within maxLen moves,
// spending at most nodeCap search nodes. With firstOnly it stops at the
// first solution found; otherwise it keeps going for shorter ones until
// the budget is spent or the search completes, in which case the answer is
// proven optimal. Returns {moves, nodes, exhausted}.
//
// The search works level by level over the phase-1 depth d1. At each level
// it first collects every subgroup state reachable in exactly d1 moves,
// then runs phase 2 on the most promising ones first — smallest total
// lower bound (d1 + phase-2 distance) first — so a short solution is
// found early, the length cap tightens, and the remaining states, which
// can no longer improve it, are skipped outright. A subgroup state seen
// at a shorter phase 1 is never searched again at a longer one: the same
// state reached later can only give a longer total. This ordering is what
// makes deep improvement affordable; a plain depth-first walk spends its
// whole budget running phase 2 on unpromising subgroup states in move
// order before it ever reaches the one holding the short solution.

export function solveCube(start, maxLen, nodeCap, firstOnly) {
  const T = buildTables();
  // `path` is the solution being built by phase 2; `dfsPath` is the
  // phase-1 path the collection walk is currently on. They are separate
  // because phase 2 runs while the collection walk is paused mid-tree.
  const path = new Int8Array(64);
  const dfsPath = new Int8Array(64);
  let best = null;
  let bestLen = maxLen + 1;
  let spent = 0;
  let stopped = false;
  const seenG1 = new Set();

  // Phase-1 distance: at least this many moves to reach the subgroup.
  // The max of three admissible heuristics: to (twist 0, slice 0), to
  // (flip 0, slice 0), and to (twist 0, flip 0).
  const dist1 = (flip, twist, slice) => Math.max(
    T.pruneSliceFlip[flip * N_SLICE + slice],
    T.pruneSliceTwist[twist * N_SLICE + slice],
    T.pruneTwistFlip[twist * N_FLIP + flip],
  );
  // Phase-2 distance: at least this many moves to solve from the subgroup.
  const dist2 = (urtodf, urftodlf, frtobr, parity) => Math.max(
    T.pruneURtoDF[(urtodf * N_SLICE24 + frtobr) * 2 + parity],
    T.pruneURFtoDLF[(urftodlf * N_SLICE24 + frtobr) * 2 + parity],
  );

  // Depth-first search inside the subgroup, from a phase-1 end state.
  // Writes its moves into path starting at index `depth` (= d1).
  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodeCap) {
      stopped = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(
        depth + 1, togo - 1,
        T.moveURtoDF[urtodf * 18 + m],
        T.moveURFtoDLF[urftodlf * 18 + m],
        T.moveFRtoBR[frtobr * 18 + m],
        parityAfter(parity, m),
        (m / 3) | 0,
      )) return true;
      if (stopped) return false;
    }
    return false;
  }

  // Run phase 2 for one collected subgroup state: try finishing it in
  // d2 moves, from its lower bound upward, while the total stays under
  // the best length found so far.
  function tryG1(node) {
    const d1 = node.d1;
    for (let i = 0; i < d1; i++) path[i] = node.path[i];
    const last = d1 === 0 ? 6 : (node.path[d1 - 1] / 3) | 0;
    for (let d2 = node.d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, node.urtodf, node.urftodlf, node.frtobr, node.parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (firstOnly) stopped = true;
        return true;
      }
      if (stopped) return false;
    }
    return false;
  }

  // Replay a phase-1 path from the start state and return the subgroup
  // coordinates it ends in (plus the phase-2 lower bound there). Used
  // when a subgroup state is found, so the collection walk itself only
  // carries the three coordinates phase 1 needs for pruning.
  function coordsAfter(d1) {
    let urftodlf = start.urftodlf;
    let frtobr = start.frtobr;
    let parity = start.parity;
    let urtoul = start.urtoul;
    let ubtodf = start.ubtodf;
    for (let i = 0; i < d1; i++) {
      const m = dfsPath[i];
      urftodlf = T.moveURFtoDLF[urftodlf * 18 + m];
      frtobr = T.moveFRtoBR[frtobr * 18 + m];
      parity = parityAfter(parity, m);
      urtoul = T.moveURtoUL[urtoul * 18 + m];
      ubtodf = T.moveUBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return null;
    return { urtodf, urftodlf, frtobr, parity, d2min: dist2(urtodf, urftodlf, frtobr, parity) };
  }

  // Collect every subgroup state reachable in exactly d1 phase-1 moves
  // that is not already known from a shorter phase 1, with its path and
  // subgroup coordinates. The walk carries only the three coordinates
  // phase 1 prunes on; a state's subgroup coordinates are replayed from
  // its path when it is found, which keeps the walk itself cheap.
  // States whose lower-bound total cannot beat the best length so far are
  // left out; they could not improve the answer even if searched.
  //
  // States are tried in batches as they are found, most promising first,
  // rather than only after the whole level is collected: a deep level's
  // collection alone can cost more nodes than the budget holds, and
  // waiting for it would throw the states already found away unsearched.
  // Trying each batch as it fills also tightens the best length early,
  // so later batches record fewer states.
  function collectG1(d1) {
    const batch = [];
    const flushBatch = () => {
      if (batch.length === 0) return;
      // Most promising first: smallest total lower bound, then smallest
      // phase-2 distance. Once a state's lower-bound total reaches the
      // best length, no later state in the batch can improve it.
      batch.sort((a, b) => (a.d1 + a.d2min) - (b.d1 + b.d2min) || a.d2min - b.d2min);
      for (const node of batch) {
        if (node.d1 + node.d2min >= bestLen) break;
        tryG1(node);
        if (stopped) break;
      }
      batch.length = 0;
    };
    function dfs(depth, togo, flip, twist, slice, last) {
      if (++spent > nodeCap) {
        stopped = true;
        return;
      }
      if (togo === 0) {
        // In the subgroup: record the state, unless the last phase-1 move
        // was itself a subgroup move (that state is reached with a shorter
        // phase 1 instead, so recording it again would only repeat work).
        if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[dfsPath[depth - 1]])) {
          const c = coordsAfter(depth);
          if (c === null) return;
          // The four subgroup coordinates determine the cube state (the
          // corners and edges left over are fixed by the parity), so they
          // are the deduplication key.
          const key = ((c.urtodf * N_URFtoDLF + c.urftodlf) * N_SLICE24 + c.frtobr) * 2 + c.parity;
          if (seenG1.has(key)) return;
          seenG1.add(key);
          if (depth + c.d2min < bestLen) {
            batch.push({
              d1: depth, path: Array.from(dfsPath.subarray(0, depth)),
              urtodf: c.urtodf, urftodlf: c.urftodlf, frtobr: c.frtobr, parity: c.parity, d2min: c.d2min,
            });
            if (batch.length >= 2000) flushBatch();
          }
        }
        return;
      }
      if (dist1(flip, twist, slice) > togo) return;
      const next = NEXT1[last];
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        dfsPath[depth] = m;
        dfs(
          depth + 1, togo - 1,
          T.moveFlip[flip * 18 + m],
          T.moveTwist[twist * 18 + m],
          (T.moveFRtoBR[slice * 24 * 18 + m] / 24) | 0,
          (m / 3) | 0,
        );
        if (stopped) return;
      }
    }
    dfs(0, d1, start.flip, start.twist, start.slice, 6);
    flushBatch();
  }

  for (let d1 = 0; d1 < bestLen && !stopped; d1++) {
    collectG1(d1);
  }
  return { moves: best, nodes: spent, exhausted: !stopped };
}

// The search coordinates of a cube: everything phase 1 and phase 2 need.
export function startCoords(cube) {
  const frtobr = COORDS.FRtoBR.get(cube);
  return {
    flip: COORDS.flip.get(cube),
    twist: COORDS.twist.get(cube),
    frtobr,
    slice: (frtobr / 24) | 0,
    parity: cornerParity(cube.cp),
    urftodlf: COORDS.URFtoDLF.get(cube),
    urtoul: COORDS.URtoUL.get(cube),
    ubtodf: COORDS.UBtoDF.get(cube),
  };
}

// -------------------------------------------------------------------- driver
//
// Node budgets. The improvement search is one call per cube, not rounds
// of small chunks: every call re-walks the phase-1 levels from the
// shallow end, so a chunked call can never reach the deep levels where
// the short solutions live. One long call per cube spends the whole
// budget going deeper instead of re-walking.
const FIRST_NODE_CAP = 1000000;
const FIRST_RETRY_NODE_CAP = 20000000;
const IMPROVE_NODES_PER_CUBE = 30000000;

function main() {
  const inDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildTables();

  const ids = readdirSync(inDir).sort().filter((d) => /^i\d{3}$/.test(d));
  const jobs = [];
  for (const id of ids) {
    let cube = null;
    try {
      const raw = readFileSync(join(inDir, id, 'cube.txt'), 'utf8').trim();
      cube = cubeFromFacelets(raw);
    } catch (e) {
      console.error(`${id}: cannot read cube.txt (${e.message})`);
    }
    jobs.push({ id, cube, start: cube ? startCoords(cube) : null, best: null, bestLen: Infinity, done: false });
  }

  // Phase A: a first solution for every cube (20-22 moves, fast).
  for (const job of jobs) {
    if (!job.cube) continue;
    let r = solveCube(job.start, 22, FIRST_NODE_CAP, true);
    if (!r.moves) r = solveCube(job.start, 22, FIRST_RETRY_NODE_CAP, true);
    if (r.moves) {
      job.best = r.moves;
      job.bestLen = r.moves.length;
    }
    if (job.bestLen <= 14) job.done = true;
  }

  // Phase B: one improvement pass per cube, each with its own node
  // budget, searching for a solution shorter than the first one. A cube
  // at 14 moves is already a perfect score (par is never below 14), so
  // it is left alone; a cube whose search completes has a proven-optimal
  // answer and needs no more work either.
  for (const job of jobs) {
    if (!job.cube || job.bestLen <= 14) continue;
    const r = solveCube(job.start, job.bestLen - 1, IMPROVE_NODES_PER_CUBE, false);
    if (r.moves && r.moves.length < job.bestLen) {
      job.best = r.moves;
      job.bestLen = r.moves.length;
    }
  }

  // Write every answer, replaying each one on its cube first as a check.
  for (const job of jobs) {
    let text = '';
    if (job.best) {
      if (!solvesCube(job.cube, job.best)) {
        console.error(`${job.id}: WARNING solution does not verify (${job.bestLen} moves)`);
      }
      text = job.best.map(moveName).join(' ');
    }
    mkdirSync(join(outDir, job.id), { recursive: true });
    writeFileSync(join(outDir, job.id, 'solution.txt'), text + '\n');
    console.error(`${job.id}: ${job.best ? `${job.bestLen} moves` : 'no solution'}${text ? `  ${text}` : ''}`);
  }
}

const IS_MAIN = typeof process !== 'undefined'
  && process.argv[1] != null
  && process.argv[1].replace(/\\/g, '/').endsWith('/main.ts');
if (IS_MAIN) main();
