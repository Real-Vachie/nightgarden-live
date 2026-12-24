// Nightgarden engine: one living terrarium. Runs the same in node (nightly) and the browser (viewer).
// Plain ES module, no dependencies. Everything random goes through the world's own seeded RNG.
// The twin garden has w.mind (sim/mind.js); a world without it runs exactly as before.
import { MIND, evalMind, steer, tend, livingCost, hiddenFrom, slowedBy } from './mind.js';

export const CFG = {
  W: 1600, H: 1000, CELL: 20,          // world size in units, plant grid cell
  DAY: 2400, SEASON_DAYS: 6,           // ticks per day (30 ticks = 1 s at x1)
  MAXB: 4,                             // plant energy per fully grown fertile cell
  GROW: 0.0055,                        // plant regrowth rate
  PLANT_EVERY: 4,                      // plants update every N ticks
  CENSUS: 600,                         // ticks between species checks / history points
  MIN_POP: 24,                         // below this, wanderers arrive
  SPLIT_T: 0.7,                        // genome distance that makes a new species
  HIDDEN: 8, INPUTS: 17, OUTPUTS: 3,
};
const NW = (CFG.INPUTS + CFG.HIDDEN) * CFG.HIDDEN + CFG.HIDDEN * CFG.OUTPUTS;
export const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'];

// ---------- RNG (sfc32, serialisable) ----------
function sfc(st) {
  let [a, b, c, d] = st;
  a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
  const t = (a + b | 0) + d | 0;
  d = d + 1 | 0; a = b ^ b >>> 9; b = c + (c << 3) | 0; c = c << 21 | c >>> 11; c = c + t | 0;
  st[0] = a; st[1] = b; st[2] = c; st[3] = d;
  return (t >>> 0) / 4294967296;
}
export function seedState(seed) {
  let h = 1779033703 ^ String(seed).length;
  for (const ch of String(seed)) { h = Math.imul(h ^ ch.charCodeAt(0), 3432918353); h = h << 13 | h >>> 19; }
  const st = [h, h ^ 0x9e3779b9, h ^ 0x85ebca6b, h ^ 0xc2b2ae35];
  for (let i = 0; i < 20; i++) sfc(st);
  return st;
}
const R = (w) => sfc(w.rng);
const gauss = (w) => { const u = R(w) || 1e-9, v = R(w); return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.2831853 * v); };

// ---------- genome ----------
export const GENES = {
  size:  [0.5, 3],     // body size
  speed: [0.2, 2],     // top speed
  sense: [30, 220],    // how far it sees
  diet:  [0, 1],       // 0 plant eater .. 1 meat eater
  birth: [0.2, 0.7],   // share of energy given to each baby
  matur: [0.45, 0.95], // how full it must be before having a baby
};
// Room to grow (Vachie, 2026-12-23): the wild garden had hit the tops above, so bodies may go past them, but every
// step past costs more than the one before (growthCost). GENES stays the ruler for mutation steps and species
// distance. The stopped minded garden (w.mind) keeps the old tops. Switch: GROW_ON = false = the old garden.
export const GROW_ON = true;
const TOP = { size: 6, speed: 4, sense: 440 };
// size must climb steepest: with cheap size (1.2-8) the hunters grew too big to feed themselves and died out in trials
const PAY = { size: 25, speed: 3, sense: 1.2 };
const topOf = (w, k) => (GROW_ON && !w.mind && TOP[k]) || GENES[k][1];
function growthCost(g) {
  let m = 1;
  for (const k in TOP) { const over = g[k] / GENES[k][1] - 1; if (over > 0) m += PAY[k] * (over + 3 * over * over); }
  return m;
}
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

export function genomeDistance(a, b) {
  let d = 0;
  for (const k in GENES) { const [lo, hi] = GENES[k]; d += Math.abs(a[k] - b[k]) / (hi - lo) * (k === 'diet' ? 2 : 1); }
  let dh = Math.abs(a.hue - b.hue) % 360; if (dh > 180) dh = 360 - dh;
  return d + dh / 140;
}

function randomBrain(w) {
  const br = new Array(NW);
  for (let i = 0; i < NW; i++) br[i] = gauss(w) * 0.3;
  // a gentle head start: move forward, steer toward the greener side
  const H = CFG.HIDDEN, I = CFG.INPUTS + H;
  br[0 * I + 0] += 1.0;               // hidden0 bias on
  br[1 * I + 3] += 1.5; br[1 * I + 5] -= 1.5; // hidden1 = left minus right plants
  br[1 * I + 6] += 1.2;               // blocked ahead -> turn
  const O = I * H;
  br[O + 0 * H + 1] += 1.5;           // turn <- hidden1
  br[O + 1 * H + 0] += 1.0;           // throttle <- hidden0
  br[O + 1 * H + 2] -= 0.3;
  return br;
}

function mutate(w, g, br) {
  const ng = { ...g };
  const big = R(w) < 0.01;
  for (const k in GENES) {
    if (R(w) < 0.35 || big) { const [lo, hi] = GENES[k]; ng[k] = clamp(ng[k] + gauss(w) * (hi - lo) * (big ? 0.2 : 0.04), lo, topOf(w, k)); }
  }
  ng.hue = ((ng.hue + gauss(w) * (big ? 30 : 5)) % 360 + 360) % 360;
  const nb = br.slice();
  for (let i = 0; i < NW; i++) if (R(w) < 0.08) nb[i] += gauss(w) * (big ? 0.6 : 0.18);
  return [ng, nb];
}

// ---------- terrain ----------
function noiseGrid(w, gw, gh, scale) {
  const cw = Math.ceil(gw / scale) + 2, ch = Math.ceil(gh / scale) + 2;
  const pts = Array.from({ length: cw * ch }, () => R(w));
  const out = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const fx = x / scale, fy = y / scale, ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const p = (i, j) => pts[(iy + j) * cw + ix + i];
    out[y * gw + x] = (p(0, 0) * (1 - sx) + p(1, 0) * sx) * (1 - sy) + (p(0, 1) * (1 - sx) + p(1, 1) * sx) * sy;
  }
  return out;
}

export function createWorld(seed) {
  const gw = CFG.W / CFG.CELL, gh = CFG.H / CFG.CELL;
  const w = { v: 1, seed: String(seed), rng: seedState(seed), tick: 0, nextId: 1, nextSp: 1, gw, gh,
    creatures: [], species: {}, history: [], events: [], counters: { births: 0, starved: 0, old: 0, eaten: 0, wanderers: 0 } };
  const a = noiseGrid(w, gw, gh, 9), b = noiseGrid(w, gw, gh, 4);
  const terr = new Uint8Array(gw * gh); // 0 land, 1 water, 2 rock
  for (let i = 0; i < gw * gh; i++) {
    const x = i % gw, y = (i / gw) | 0;
    const edge = Math.min(x, y, gw - 1 - x, gh - 1 - y);
    const e = a[i] * 0.75 + b[i] * 0.25 + (edge < 2 ? 0.25 : 0);
    terr[i] = e < 0.33 ? 1 : e > 0.74 ? 2 : 0;
  }
  // fertility: richer near water
  const dist = new Int16Array(gw * gh).fill(99), q = [];
  for (let i = 0; i < gw * gh; i++) if (terr[i] === 1) { dist[i] = 0; q.push(i); }
  for (let qi = 0; qi < q.length; qi++) {
    const i = q[qi], x = i % gw, y = (i / gw) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
      const j = ny * gw + nx; if (dist[j] > dist[i] + 1) { dist[j] = dist[i] + 1; q.push(j); }
    }
  }
  const fert = new Float32Array(gw * gh), plants = new Float32Array(gw * gh);
  for (let i = 0; i < gw * gh; i++) {
    fert[i] = terr[i] ? 0 : clamp(1.05 - dist[i] / 14, 0.12, 1) * (0.7 + 0.6 * b[i]);
    plants[i] = fert[i] * CFG.MAXB * 0.6;
  }
  w.terr = terr; w.fert = fert; w.plants = plants;
  w.regions = nameRegions(w);
  w.carcasses = [];
  for (let gI = 0; gI < 6; gI++) {
    const base = founderGenome(w), grp = [];
    for (let i = 0; i < 28; i++) { const c = spawnWanderer(w, true, base); grp.push(c); }
    newSpecies(w, grp, null);
  }
  census(w);
  return w;
}

// ---------- places ----------
function nameRegions(w) {
  // compass areas; the biggest lake gets a name of its own
  const { gw, gh, terr } = w, seen = new Uint8Array(gw * gh); let best = [];
  for (let i = 0; i < gw * gh; i++) if (terr[i] === 1 && !seen[i]) {
    const comp = [i]; seen[i] = 1;
    for (let k = 0; k < comp.length; k++) {
      const c = comp[k], x = c % gw, y = (c / gw) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const j = ny * gw + nx; if (terr[j] === 1 && !seen[j]) { seen[j] = 1; comp.push(j); }
      }
    }
    const inner = comp.filter(c => { const x = c % gw, y = (c / gw) | 0; return x > 1 && y > 1 && x < gw - 2 && y < gh - 2; });
    if (inner.length > best.length) best = inner;
  }
  let lx = 0, ly = 0; for (const c of best) { lx += c % gw; ly += (c / gw) | 0; }
  return { lake: best.length ? { x: (lx / best.length + 0.5) * CFG.CELL, y: (ly / best.length + 0.5) * CFG.CELL, r: Math.sqrt(best.length) * CFG.CELL * 0.8 } : null };
}
export function placeName(w, x, y) {
  const L = w.regions.lake;
  if (L && Math.hypot(x - L.x, y - L.y) < L.r * 1.3) return 'by the Great Pond';
  const ns = y < CFG.H / 3 ? 'north' : y > CFG.H * 2 / 3 ? 'south' : '';
  const ew = x < CFG.W / 3 ? 'west' : x > CFG.W * 2 / 3 ? 'east' : '';
  const ci = cellAt(w, x, y), t = w.terr[ci];
  const kind = t === 1 ? 'shallows' : w.fert[ci] > 0.65 ? 'meadow' : w.fert[ci] < 0.3 ? 'scrubland' : 'grassland';
  return `in the ${(ns + ew) || 'central'} ${kind}`.replace('northwest', 'north-west').replace('northeast', 'north-east').replace('southwest', 'south-west').replace('southeast', 'south-east');
}

// ---------- creatures ----------
export const radius = (g) => 3 + 3 * g.size;
const capacity = (g) => 40 * Math.pow(g.size, 1.4) + 10;
const bodyValue = (g) => 14 * Math.pow(g.size, 1.4);
function cellAt(w, x, y) { return clamp((y / CFG.CELL) | 0, 0, w.gh - 1) * w.gw + clamp((x / CFG.CELL) | 0, 0, w.gw - 1); }
const blocked = (w, x, y) => x < 4 || y < 4 || x > CFG.W - 4 || y > CFG.H - 4 || w.terr[cellAt(w, x, y)] === 2;

function founderGenome(w) {
  return { size: 0.7 + R(w) * 1.0, speed: 0.5 + R(w) * 0.8, sense: 50 + R(w) * 100, diet: R(w) * 0.25,
    birth: 0.3 + R(w) * 0.2, matur: 0.55 + R(w) * 0.25, hue: R(w) * 360 };
}
function spawnWanderer(w, initial, base) {
  let x, y; do { x = R(w) * CFG.W; y = R(w) * CFG.H; } while (w.terr[cellAt(w, x, y)] !== 0);
  const g = { ...(base || founderGenome(w)) };
  if (base) { g.hue = (g.hue + gauss(w) * 4 + 360) % 360; g.size = clamp(g.size + gauss(w) * 0.04, 0.5, 3); }
  const c = makeCreature(w, x, y, g, randomBrain(w), 0, null);
  c.e = capacity(g) * 0.6;
  if (!initial) { w.counters.wanderers++; c.wanderer = 1; }
  return c;
}
function makeCreature(w, x, y, g, br, gen, parent) {
  const c = { id: w.nextId++, x, y, a: R(w) * 6.2831853, v: 0, e: 0, age: 0, g, br, mem: new Array(CFG.HIDDEN).fill(0),
    gen, sp: parent ? parent.sp : 0, kills: 0, kids: 0, atk: 0 };
  if (parent && parent.m && w.mind && (w.mind.count || 0) < MIND.CAP) { w.mind.count = (w.mind.count || 0) + 1; c.m = 1; c.ls = clamp((parent.ls ?? 0.5) + gauss(w) * 0.06, 0, 1); } // how much it listens to the mind, inherited
  w.creatures.push(c);
  return c;
}

// ---------- the tick ----------
const grid = new Map();
const cgrid = new Map(), EMPTY = [];
function nearCarcasses(c, range) {
  if (!cgrid.size) return EMPTY;
  const out = [], r = Math.ceil(range / 80), cx = (c.x / 80) | 0, cy = (c.y / 80) | 0;
  for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) { const b = cgrid.get(i * 1000 + j); if (b) for (const k of b) out.push(k); }
  return out;
}
function rebuildGrid(w) {
  grid.clear(); cgrid.clear();
  for (const k of w.carcasses) { const key = ((k.x / 80) | 0) * 1000 + ((k.y / 80) | 0); let b = cgrid.get(key); if (!b) cgrid.set(key, b = []); b.push(k); }
  for (const c of w.creatures) { const k = ((c.x / 80) | 0) * 1000 + ((c.y / 80) | 0); let b = grid.get(k); if (!b) grid.set(k, b = []); b.push(c); }
}
function nearest(c, range, w) {
  let best = null, bd = range * range;
  const r = Math.ceil(range / 80), cx = (c.x / 80) | 0, cy = (c.y / 80) | 0;
  for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) {
    const b = grid.get(i * 1000 + j); if (!b) continue;
    for (const o of b) { if (o === c || o.dead || (w && hiddenFrom(w, c, o))) continue; const dx = o.x - c.x, dy = o.y - c.y, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = o; } }
  }
  return best;
}

function* near(c, range) {
  const r = Math.ceil(range / 80), cx = (c.x / 80) | 0, cy = (c.y / 80) | 0;
  for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) { const b = grid.get(i * 1000 + j); if (b) yield* b; }
}
let MCTX = null;
function mctx() {
  return MCTX || (MCTX = { cap: capacity, light, season: seasonIdx, near, MAXB: CFG.MAXB, DAY: CFG.DAY, event: (w, k, sc, text, at) => event(w, k, sc, text, at), place: placeName });
}

export function light(w) { const p = (w.tick % CFG.DAY) / CFG.DAY; return clamp(0.5 - 0.6 * Math.cos(6.2831853 * p), 0.08, 1); }
export function seasonIdx(w) { return Math.floor(w.tick / (CFG.DAY * CFG.SEASON_DAYS)) % 4; }
const seasonGrowth = [1.1, 1.3, 0.8, 0.35];
export function calendar(w) {
  const day = Math.floor(w.tick / CFG.DAY), year = Math.floor(day / (CFG.SEASON_DAYS * 4)) + 1;
  return { year, season: SEASONS[seasonIdx(w)], day: day % CFG.SEASON_DAYS + 1, totalDays: day + 1 };
}

const inp = new Float64Array(CFG.INPUTS + CFG.HIDDEN), hid = new Float64Array(CFG.HIDDEN);

export function step(w) {
  const L = light(w);
  if (w.tick % CFG.PLANT_EVERY === 0) {
    const s = seasonGrowth[seasonIdx(w)] * (0.4 + 0.6 * L) * CFG.GROW * CFG.PLANT_EVERY, P = w.plants, F = w.fert;
    for (let i = 0; i < P.length; i++) { const mx = F[i] * CFG.MAXB; if (mx > 0) { const b = P[i]; P[i] = Math.min(mx, b + s * (b + 0.08 * mx) * (1 - b / mx)); } }
  }
  rebuildGrid(w);
  const H = CFG.HIDDEN, I = CFG.INPUTS + H, O = I * H;
  const list = w.creatures, M = w.mind && w.mind.alive ? w.mind : null;
  if (M) w._C = CFG.CELL;
  for (let ci = 0; ci < list.length; ci++) {
    const c = list[ci]; if (c.dead) continue;
    const g = c.g, rad = radius(g), cap = capacity(g), sense = g.sense * (0.55 + 0.45 * L);
    // senses
    const here = cellAt(w, c.x, c.y);
    inp[0] = 1; inp[1] = c.e / cap; inp[2] = w.plants[here] / CFG.MAXB;
    const pd = Math.min(sense * 0.5, 70);
    for (let k = 0; k < 3; k++) {
      const an = c.a + (k - 1) * 0.6, px = c.x + Math.cos(an) * pd, py = c.y + Math.sin(an) * pd;
      inp[3 + k] = (px < 0 || py < 0 || px >= CFG.W || py >= CFG.H) ? 0 : w.plants[cellAt(w, px, py)] / CFG.MAXB;
    }
    const ax = c.x + Math.cos(c.a) * (rad + 10), ay = c.y + Math.sin(c.a) * (rad + 10);
    inp[6] = blocked(w, ax, ay) ? 1 : w.terr[cellAt(w, ax, ay)] === 1 ? 0.5 : 0;
    const o = nearest(c, sense, M ? w : null);
    if (o) {
      const dx = o.x - c.x, dy = o.y - c.y, d = Math.hypot(dx, dy), rel = Math.atan2(dy, dx) - c.a;
      inp[7] = 1; inp[8] = Math.sin(rel); inp[9] = Math.cos(rel); inp[10] = 1 - d / sense;
      inp[11] = clamp(Math.log(o.g.size / g.size), -2, 2); inp[12] = o.sp === c.sp ? 1 : -1;
    } else { inp[7] = 0; inp[8] = 0; inp[9] = 0; inp[10] = 0; inp[11] = 0; inp[12] = 0; }
    inp[13] = L;
    let cc = null, cd = sense * sense;
    for (const k of nearCarcasses(c, sense)) { const dx = k.x - c.x, dy = k.y - c.y, d = dx * dx + dy * dy; if (d < cd) { cd = d; cc = k; } }
    if (cc) { const rel = Math.atan2(cc.y - c.y, cc.x - c.x) - c.a; inp[14] = Math.sin(rel); inp[15] = Math.cos(rel); inp[16] = 1 - Math.sqrt(cd) / sense; }
    else { inp[14] = 0; inp[15] = 0; inp[16] = 0; }
    for (let h = 0; h < H; h++) inp[CFG.INPUTS + h] = c.mem[h];
    // think
    const br = c.br;
    for (let h = 0; h < H; h++) { let s = 0; const off = h * I; for (let i = 0; i < I; i++) s += br[off + i] * inp[i]; hid[h] = Math.tanh(s); }
    for (let h = 0; h < H; h++) c.mem[h] = hid[h];
    let o0 = 0, o1 = 0, o2 = 0;
    for (let h = 0; h < H; h++) { o0 += br[O + h] * hid[h]; o1 += br[O + H + h] * hid[h]; o2 += br[O + 2 * H + h] * hid[h]; }
    // act
    c.a += Math.tanh(o0) * 0.16;
    const inWater = w.terr[here] === 1;
    c.v = (1 / (1 + Math.exp(-o1))) * g.speed * 1.3 * (inWater ? 0.35 : 1);
    if (M) {
      if (c.m) { if (w.tick % MIND.EVAL_EVERY === c.id % MIND.EVAL_EVERY) evalMind(w, c, mctx()); steer(c); }
      else if (slowedBy(w, c)) c.v *= 0.5;
    }
    const nx = c.x + Math.cos(c.a) * c.v, ny = c.y + Math.sin(c.a) * c.v;
    if (!blocked(w, nx, ny)) { c.x = nx; c.y = ny; } else { c.a += 1.2 + R(w); c.v = 0; }
    // eat plants
    const plantEff = 1 - Math.pow(g.diet, 2), meatEff = Math.pow(g.diet, 0.5);
    if (cc && meatEff > 0.05 && cd < (rad + 10) * (rad + 10)) {
      const bite = Math.min(cc.e, 0.4 * g.size); cc.e -= bite; c.e += bite * meatEff;
    }
    if (plantEff > 0.02) {
      const bite = Math.min(w.plants[here], 0.05 * g.size * (c.v < 0.5 * g.speed ? 1.4 : 0.7));
      w.plants[here] -= bite; c.e += bite * plantEff * 1.6;
    }
    // attack
    c.atk = 0;
    if (o2 > 0 && o && g.diet > 0.05) {
      const d = Math.hypot(o.x - c.x, o.y - c.y);
      if (d < rad + radius(o.g) + 3) {
        c.atk = 1; c.e -= 0.01 * g.size;
        const dmg = 0.9 * g.size * g.diet * clamp(g.size / o.g.size, 0.3, 2);
        o.e -= dmg; c.e += dmg * meatEff * 0.6;
        if (o.e <= 0) { kill(w, o, 'eaten', c); c.e += bodyValue(o.g) * meatEff; c.kills++; }
      }
    }
    // pay to live
    c.e -= (0.009 * Math.pow(g.size, 0.8) + 0.0035 * g.size * c.v * c.v + 0.00003 * g.sense + 0.003 + (inWater ? 0.004 : 0)) * (M && c.m ? livingCost(w, c) : 1) * growthCost(g);
    if (M && c.m) tend(w, c, mctx());
    if (c.e > cap) c.e = cap;
    c.age++;
    if (c.e <= 0) { kill(w, c, 'starved'); continue; }
    if (c.age > 7000 + 5000 * g.size) { kill(w, c, 'old'); continue; }
    // babies
    if (c.age > 400 && c.e > g.matur * cap) {
      const share = c.e * g.birth; c.e -= share;
      const [ng, nb] = mutate(w, g, c.br);
      const an = R(w) * 6.28, bx = c.x + Math.cos(an) * rad * 2, by = c.y + Math.sin(an) * rad * 2;
      if (!blocked(w, bx, by)) {
        const k = makeCreature(w, bx, by, ng, nb, c.gen + 1, c);
        k.e = Math.min(share * 0.9, capacity(ng)); c.kids++; w.counters.births++; if (c.m && w.mind) w.mind.stats.births = (w.mind.stats.births || 0) + 1;
      }
    }
  }
  if (w.creatures.some(c => c.dead)) w.creatures = w.creatures.filter(c => !c.dead);
  if (w.carcasses.length) { for (const k of w.carcasses) k.e -= 0.003; w.carcasses = w.carcasses.filter(k => k.e > 0.2); }
  w.tick++;
  if (w.creatures.length < CFG.MIN_POP && w.tick % 120 === 0) {
    const c = spawnWanderer(w, false);
    event(w, 'wanderer', 1, `A wanderer arrived ${placeName(w, c.x, c.y)}`, c);
  }
  if (w.tick % CFG.CENSUS === 0) census(w);
}

function kill(w, c, why, by) {
  c.dead = 1; w.counters[why]++;
  if (c.m && w.mind) { const d = w.mind.stats.deaths || (w.mind.stats.deaths = {}); d[why] = (d[why] || 0) + 1; }
  if (why !== 'eaten' && w.carcasses.length < 300) w.carcasses.push({ x: c.x, y: c.y, e: bodyValue(c.g), s: c.g.size });
  const s = w.species[c.sp]; if (s) s.deaths[why] = (s.deaths[why] || 0) + 1;
  if (by && w.species[by.sp]) w.species[by.sp].kills = (w.species[by.sp].kills || 0) + 1;
}

export function event(w, kind, score, text, at, extra) {
  const e = { t: w.tick, kind, score, text, ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}), ...(extra || {}) };
  w.events.push(e);
  if (w.events.length > 400) w.events.splice(0, w.events.length - 400);
  if (w.onEvent) w.onEvent(e);
}

// ---------- species ----------
function centroid(members) {
  const g = {}; for (const k in GENES) g[k] = 0;
  let hx = 0, hy = 0;
  for (const c of members) { for (const k in GENES) g[k] += c.g[k]; hx += Math.cos(c.g.hue * Math.PI / 180); hy += Math.sin(c.g.hue * Math.PI / 180); }
  for (const k in GENES) g[k] /= members.length;
  g.hue = (Math.atan2(hy, hx) * 180 / Math.PI + 360) % 360;
  return g;
}

const SYL1 = ['ba', 'po', 'mi', 'ru', 'ta', 'ko', 'ne', 'shi', 'lo', 'fen', 'wi', 'dar', 'pel', 'su', 'ga', 'tiv', 'mo', 'ari', 'qua', 'zel'];
const SYL2 = ['lin', 'ra', 'mop', 'dle', 'ri', 'sk', 'tt', 'vo', 'mble', 'ffin', 'nda', 'pik', 'wen', 'rro', 'zu', 'th'];
function hueWord(h) {
  const names = [[15, 'Rose'], [40, 'Amber'], [65, 'Honey'], [95, 'Lime'], [150, 'Moss'], [190, 'Teal'], [230, 'Sky'], [265, 'Indigo'], [300, 'Plum'], [340, 'Berry'], [361, 'Rose']];
  for (const [lim, n] of names) if (h < lim) return n;
  return 'Rose';
}
export function describe(g, color) {
  const size = g.size < 0.9 ? 'tiny ' : g.size < 1.3 ? '' : g.size < 2 ? 'big ' : 'giant ';
  const trait = g.speed > 1.4 ? 'swift ' : g.speed < 0.5 ? 'slow ' : g.sense > 160 ? 'keen-eyed ' : g.birth < 0.3 ? 'brood ' : '';
  const role = g.diet > 0.62 ? 'hunter' : g.diet > 0.35 ? 'forager' : 'grazer';
  return `${hueWord(color)} ${size}${trait}${role}`.replace(/\s+/g, ' ').toLowerCase();
}
export function speciesName(w, g) {
  const size = g.size < 0.9 ? 'Tiny ' : g.size < 1.3 ? '' : g.size < 2 ? 'Big ' : 'Giant ';
  const trait = g.speed > 1.4 ? 'Swift ' : g.speed < 0.5 ? 'Slow ' : g.sense > 160 ? 'Keen-eyed ' : g.birth < 0.3 ? 'Brood ' : '';
  const role = g.diet > 0.65 ? 'Hunter' : g.diet > 0.35 ? 'Forager' : 'Grazer';
  const used = new Set(Object.values(w.species).map(s => s.nick));
  let nick = '';
  for (let tries = 0; tries < 50 && (!nick || used.has(nick)); tries++) {
    nick = SYL1[(R(w) * SYL1.length) | 0] + (tries > 20 ? SYL1[(R(w) * SYL1.length) | 0] : '') + SYL2[(R(w) * SYL2.length) | 0];
    nick = nick[0].toUpperCase() + nick.slice(1);
  }
  return { name: `${hueWord(g.hue)} ${size}${trait}${role}`.replace(/\s+/g, ' ').toLowerCase(), nick };
}

function newSpecies(w, members, parentId) {
  const g = centroid(members);
  const pc = parentId && w.species[parentId] ? (w.species[parentId].color ?? w.species[parentId].hue) : null;
  const color = pc === null ? g.hue : ((pc + (50 + R(w) * 70) * (R(w) < 0.5 ? -1 : 1)) % 360 + 360) % 360;
  let mx = 0, my = 0; for (const c of members) { mx += c.x; my += c.y; } mx /= members.length; my /= members.length;
  const nm = speciesName(w, g);
  const s = { id: w.nextSp++, parent: parentId, name: describe(g, color), nick: nm.nick, born: w.tick, died: null, g, hue: color, color,
    count: members.length, peak: members.length, peakT: w.tick, where: placeName(w, mx, my), deaths: {}, kills: 0, maxGen: 0 };
  w.species[s.id] = s;
  for (const c of members) c.sp = s.id;
  return s;
}

function census(w) {
  const by = new Map();
  for (const c of w.creatures) { let a = by.get(c.sp); if (!a) by.set(c.sp, a = []); a.push(c); }
  // unassigned (start of world / wanderers) form one species per arrival group
  const un = by.get(0);
  if (un) {
    by.delete(0);
    const s = newSpecies(w, un, null);
    by.set(s.id, un);
    if (w.tick > 0) event(w, 'arrival', 2, `Newcomers settled ${s.where}: the ${s.nick} (${s.name}s)`, null, { sp: s.id });
  }
  // splits
  for (const [id, mem] of [...by]) {
    if (mem.length < 10) continue;
    const pick = mem[(R(w) * mem.length) | 0];
    let A = pick, B = pick, d0 = -1;
    for (const c of mem) { const d = genomeDistance(c.g, pick.g); if (d > d0) { d0 = d; A = c; } }
    d0 = -1; for (const c of mem) { const d = genomeDistance(c.g, A.g); if (d > d0) { d0 = d; B = c; } }
    if (d0 < CFG.SPLIT_T) continue;
    let ca = A.g, cb = B.g, ga = [], gb = [];
    for (let it = 0; it < 3; it++) {
      ga = []; gb = [];
      for (const c of mem) (genomeDistance(c.g, ca) <= genomeDistance(c.g, cb) ? ga : gb).push(c);
      if (!ga.length || !gb.length) break;
      ca = centroid(ga); cb = centroid(gb);
    }
    if (ga.length < 4 || gb.length < 4 || genomeDistance(ca, cb) < CFG.SPLIT_T) continue;
    const small = ga.length < gb.length ? ga : gb, big = small === ga ? gb : ga;
    const par = w.species[id];
    const s = newSpecies(w, small, id);
    by.set(id, big); by.set(s.id, small);
    const sc = s.g.diet > 0.6 && par.g.diet < 0.5 ? 6 : 3;
    event(w, 'split', sc, `The ${s.nick} (${s.name}s) branched off from the ${par.nick} ${s.where}`, null, { sp: s.id, parent: id });
  }
  // update stats, extinctions
  const counts = {};
  for (const id in w.species) {
    const s = w.species[id]; if (s.died !== null) continue;
    const mem = by.get(+id) || [];
    s.count = mem.length;
    if (!mem.length) {
      s.died = w.tick;
      event(w, 'extinct', s.peak > 40 ? 4 : 1, `The ${s.nick} (${s.name}s) died out`, null, { sp: s.id });
      continue;
    }
    s.g = centroid(mem); s.name = describe(s.g, s.color ?? s.hue); s.hue = s.color ?? s.g.hue;
    for (const c of mem) if (c.gen > s.maxGen) s.maxGen = c.gen;
    if (mem.length > s.peak) { s.peak = mem.length; s.peakT = w.tick; }
    counts[id] = mem.length;
  }
  // hunters: a species whose average diet is mostly meat
  const hunters = Object.keys(counts).filter((id) => w.species[id].g.diet > 0.62 && counts[id] >= 5);
  if (hunters.length && !w.hunterAlive) {
    const h = w.species[hunters[0]];
    if (!w.hadHunters) event(w, 'hunters', 8, `For the first time, a species hunts: the ${h.nick} (${h.name}s) ${h.where}`, null, { sp: h.id });
    else event(w, 'hunters', 6, `Hunters are back: the ${h.nick} (${h.name}s) ${h.where}`, null, { sp: h.id });
    w.hadHunters = 1; w.hunterAlive = 1;
  } else if (hunters.length) w.noHunt = 0;
  else if (w.hunterAlive && ++w.noHunt >= 4) { w.hunterAlive = 0; w.noHunt = 0; event(w, 'nohunters', 5, 'The last hunters died out; only plant eaters are left', null); }
  // tidy: small species that died out a while ago leave the books; their children move up a branch
  for (const id in w.species) {
    const s = w.species[id];
    if (s.died !== null && s.peak < 10 && w.tick - s.died > CFG.DAY) {
      for (const o of Object.values(w.species)) if (o.parent === s.id) o.parent = s.parent;
      delete w.species[id];
    }
  }
  if (w.mind && w.mind.alive) {
    let n = 0; for (const c of w.creatures) if (c.m) n++;
    w.mind.count = n; if (n > (w.mind.peak || 0)) w.mind.peak = n;
    if (!n) { w.mind.alive = 0; w.mind.died = w.tick; event(w, 'mindlost', 9, 'The last of the Minded died; their rules and buildings are all that is left', null); }
  }
  let plants = 0; for (let i = 0; i < w.plants.length; i++) plants += w.plants[i];
  w.history.push({ t: w.tick, c: counts, p: Math.round(plants) });
  if (w.history.length > 3000) w.history = w.history.filter((_, i) => i % 2 === 0 || i > w.history.length - 200);
  // dominance change
  let dom = null, dn = 0; for (const id in counts) if (counts[id] > dn) { dn = counts[id]; dom = +id; }
  if (dom && w.dominant && dom !== w.dominant && dn > 30) {
    const prev = w.species[w.dominant];
    w.domRun = w.domCand === dom ? (w.domRun || 0) + 1 : 1; w.domCand = dom;
    if (prev && dn > (prev.count || 0) * 1.25 && w.domRun >= 3) {
      event(w, 'takeover', 5, `The ${w.species[dom].nick} overtook the ${prev.nick} as the most common creature`, null, { sp: dom, prev: w.dominant });
      w.dominant = dom;
    }
  } else if (dom && !w.dominant) w.dominant = dom;
  if (w.dominant && !counts[w.dominant]) w.dominant = dom;
}

// ---------- save / load ----------
const r1 = (v) => Math.round(v * 10) / 10, r3 = (v) => Math.round(v * 1000) / 1000;
export function serialize(w) {
  return JSON.stringify({
    v: w.v, seed: w.seed, rng: w.rng, tick: w.tick, nextId: w.nextId, nextSp: w.nextSp, gw: w.gw, gh: w.gh,
    terr: Array.from(w.terr), fert: Array.from(w.fert, r3), plants: Array.from(w.plants, r3), regions: w.regions,
    carcasses: w.carcasses.map(k => ({ x: r1(k.x), y: r1(k.y), e: r3(k.e), s: r3(k.s) })), species: w.species, history: w.history, events: w.events, counters: w.counters, dominant: w.dominant, hadHunters: w.hadHunters, hunterAlive: w.hunterAlive, domCand: w.domCand, domRun: w.domRun, noHunt: w.noHunt,
    ...(w.mind ? { mind: w.mind } : {}),
    creatures: w.creatures.map(({ mg, mp, mw, mr, ...c }) => ({ ...c, x: r1(c.x), y: r1(c.y), a: r3(c.a), e: r3(c.e), v: r3(c.v),
      g: Object.fromEntries(Object.entries(c.g).map(([k, v]) => [k, r3(v)])), br: c.br.map(r3), mem: c.mem.map(r3) })),
  });
}
export function deserialize(json) {
  const o = typeof json === 'string' ? JSON.parse(json) : json;
  o.terr = Uint8Array.from(o.terr); o.fert = Float32Array.from(o.fert); o.plants = Float32Array.from(o.plants);
  return o;
}
