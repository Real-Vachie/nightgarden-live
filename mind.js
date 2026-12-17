// Nightgarden mind: one family line ("the Minded") whose behaviour and small world changes come from rules
// written at night by two Claude agents (Dreamer + Judge, run/mind.mjs). This file only RUNS those rules:
// plain data (JSON) checked here, never code, so the public page can run it safely in any browser.
// A world without w.mind is untouched by everything in this file.

export const MIND = {
  EVAL_EVERY: 30,      // ticks between rule checks per creature
  MAX_RULES: 8,
  MAX_PROJECTS: 3,     // unfinished at once
  MAX_BUILT: 14,       // finished things kept
  MAX_CELLS: 160,      // terrain cells the mind may ever change (of 4000)
  WORK_RATE: 0.035,    // energy a worker puts in per tick
  STORE_MAX: 240,      // energy a granary holds
  CAP: 40,             // most Minded the mind can hold; babies past that are born ordinary (Vachie, 2026-12-16: "more rare and harder to maintain")
  BRAIN: 1.25,         // a Minded pays 25% more energy to live (its brain)
};

// what a project can put in a place; cost = energy per cell
export const EFFECTS = {
  dig:    { cost: 30, say: 'dig the ground into water (a pond)' },
  fill:   { cost: 30, say: 'fill water in with earth (new land)' },
  pile:   { cost: 25, say: 'pile stones into rock (a wall nobody can walk through)' },
  clear:  { cost: 35, say: 'clear rock away into bare land' },
  sow:    { cost: 12, say: 'make land richer: plants grow back more there (+0.3 fertility, max 1)' },
  den:    { cost: 14, say: 'a hiding place: Minded inside cannot be seen by other species' },
  shelter:{ cost: 10, say: 'shelter: Minded inside use 30% less energy to live' },
  store:  { cost: 16, say: 'a food store: full Minded inside put spare energy in, hungry Minded inside take it out' },
  thorns: { cost: 10, say: 'thorns: other species move at half speed inside' },
};
const TERRAIN_FX = { dig: 1, fill: 0, pile: 2, clear: 0 };
export const SHAPES = { spot: 'one cell', patch: '3 x 3 cells around the spot', ring: 'the 8 cells around the spot (the middle stays open)', line: 'a straight line from the spot to x2,y2, at most 10 cells' };

export const CONDS = {
  hunger:   'number 0..1, 1 = starving',
  energy:   'number 0..1, 1 = full',
  season:   'Spring | Summer | Autumn | Winter',
  night:    'true | false',
  threat:   'true | false: a creature of another species that eats meat is within sight',
  danger:   'true | false: a hunter (another species, mostly meat) within sight and bigger than me',
  kin_near: 'number: Minded within 60 units',
  crowd:    'number: all creatures within 60 units',
  food_here:'number 0..1: plants under my feet',
  in_water: 'true | false',
  nest_dist:'number: units from the nest',
  age_days: 'number',
  in_built: 'name (or effect, e.g. "store") of a built place I am standing in, or "none"',
};
export const OPS = ['<', '>', '=', '!='];
export const ACTS = {
  go:    'walk toward a target with strength 0.1..1: nest | food | water | kin | away (from the nearest meat eater) | mark:<name> | built:<name>',
  pace:  'walk at this share of top speed, speed 0.2..1',
  rest:  'stand still to save energy',
  work:  'walk to the nearest unfinished project and work on it (costs energy, builds it)',
  share: 'give a little energy to the hungriest Minded within 25 units (only if I am above half full)',
};

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const cellOf = (w, x, y, C) => clamp((y / C) | 0, 0, w.gh - 1) * w.gw + clamp((x / C) | 0, 0, w.gw - 1);
const SEAS = ['Spring', 'Summer', 'Autumn', 'Winter'];
const word = (s, n = 32) => String(s ?? '').replace(/[^\p{L}\p{N} '’,.!?:()-]/gu, '').slice(0, n).trim();

// ---------- checking what the agents send (returns {ok, item, why}) ----------
export function checkRule(r) {
  if (!r || typeof r !== 'object') return { ok: false, why: 'not an object' };
  const name = word(r.name, 40); if (!name) return { ok: false, why: 'rule needs a name' };
  const when = Array.isArray(r.when) ? r.when : [];
  if (when.length > 4) return { ok: false, why: 'at most 4 conditions' };
  const out = [];
  for (const c of when) {
    if (!Array.isArray(c) || c.length !== 3) return { ok: false, why: 'condition must be [what, op, value]' };
    const [k, op, v] = c;
    if (!CONDS[k]) return { ok: false, why: `unknown condition "${k}"` };
    if (!OPS.includes(op)) return { ok: false, why: `unknown op "${op}"` };
    if (['season', 'in_built'].includes(k) || typeof v === 'boolean') { if (op !== '=' && op !== '!=') return { ok: false, why: `${k} only with = or !=` }; }
    if (k === 'season' && !SEAS.includes(v)) return { ok: false, why: 'season must be Spring/Summer/Autumn/Winter' };
    if (['night', 'threat', 'danger', 'in_water'].includes(k) && typeof v !== 'boolean') return { ok: false, why: `${k} takes true/false` };
    if (['hunger', 'energy', 'food_here', 'kin_near', 'crowd', 'nest_dist', 'age_days'].includes(k) && typeof v !== 'number') return { ok: false, why: `${k} takes a number` };
    out.push([k, op, typeof v === 'string' ? word(v, 40) : v]);
  }
  const acts = Array.isArray(r.do) ? r.do : r.do ? [r.do] : [];
  if (!acts.length || acts.length > 2) return { ok: false, why: 'do: 1 or 2 actions' };
  const dos = [];
  for (const a of acts) {
    if (!a || !ACTS[a.act]) return { ok: false, why: `unknown action "${a && a.act}"` };
    const d = { act: a.act };
    if (a.act === 'go') {
      const to = String(a.to || '');
      if (!/^(nest|food|water|kin|away|mark:.+|built:.+)$/.test(to)) return { ok: false, why: `go: unknown target "${to}"` };
      d.to = to.includes(':') ? to.split(':')[0] + ':' + word(to.split(':').slice(1).join(':'), 40) : to;
      d.s = clamp(+a.strength || 0.5, 0.1, 1);
    }
    if (a.act === 'pace') d.v = clamp(+a.speed || 0.6, 0.2, 1);
    dos.push(d);
  }
  return { ok: true, item: { name, why: word(r.why, 160), when: out, do: dos, fired: 0 } };
}

export function cellsFor(w, p, C) {
  const cx = clamp((p.x / C) | 0, 0, w.gw - 1), cy = clamp((p.y / C) | 0, 0, w.gh - 1), out = [];
  const add = (x, y) => { if (x >= 1 && y >= 1 && x < w.gw - 1 && y < w.gh - 1) out.push(y * w.gw + x); };
  if (p.shape === 'spot') add(cx, cy);
  else if (p.shape === 'patch') { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) add(cx + dx, cy + dy); }
  else if (p.shape === 'ring') { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) add(cx + dx, cy + dy); }
  else if (p.shape === 'line') {
    const ex = clamp((p.x2 / C) | 0, 0, w.gw - 1), ey = clamp((p.y2 / C) | 0, 0, w.gh - 1), n = Math.max(Math.abs(ex - cx), Math.abs(ey - cy));
    for (let i = 0; i <= Math.min(n, 9); i++) add(Math.round(cx + (ex - cx) * i / Math.max(1, n)), Math.round(cy + (ey - cy) * i / Math.max(1, n)));
  }
  return [...new Set(out)];
}

export function checkProject(w, p, C) {
  if (!p || typeof p !== 'object') return { ok: false, why: 'not an object' };
  const name = word(p.name, 40); if (!name) return { ok: false, why: 'project needs a name' };
  const m = w.mind;
  if ([...m.projects, ...m.built].some((b) => b.name.toLowerCase() === name.toLowerCase())) return { ok: false, why: `"${name}" already exists` };
  if (m.projects.length >= MIND.MAX_PROJECTS) return { ok: false, why: `already ${MIND.MAX_PROJECTS} unfinished projects` };
  const fx = (Array.isArray(p.effects) ? p.effects : [p.effects]).filter(Boolean);
  if (!fx.length || fx.length > 3) return { ok: false, why: 'effects: 1 to 3' };
  for (const f of fx) if (!EFFECTS[f]) return { ok: false, why: `unknown effect "${f}"` };
  if (fx.filter((f) => TERRAIN_FX[f] !== undefined).length > 1) return { ok: false, why: 'only one of dig/fill/pile/clear per project' };
  if (!SHAPES[p.shape]) return { ok: false, why: `unknown shape "${p.shape}"` };
  const x = +p.x, y = +p.y;
  if (!(x >= 0 && x <= w.gw * C && y >= 0 && y <= w.gh * C)) return { ok: false, why: 'x,y outside the garden' };
  if (p.shape === 'line' && !(+p.x2 >= 0 && +p.x2 <= w.gw * C && +p.y2 >= 0 && +p.y2 <= w.gh * C)) return { ok: false, why: 'line needs x2,y2 inside the garden' };
  const item = { name, why: word(p.why, 160), effects: fx, shape: p.shape, x: Math.round(x), y: Math.round(y), ...(p.shape === 'line' ? { x2: Math.round(+p.x2), y2: Math.round(+p.y2) } : {}) };
  const cells = cellsFor(w, item, C);
  if (!cells.length) return { ok: false, why: 'no usable cells there (too near the edge)' };
  const terr = fx.find((f) => TERRAIN_FX[f] !== undefined);
  if (terr && m.cellsUsed + cells.length > MIND.MAX_CELLS) return { ok: false, why: `land-change limit reached (${m.cellsUsed}/${MIND.MAX_CELLS} cells used)` };
  item.cost = Math.round(cells.length * fx.reduce((a, f) => a + EFFECTS[f].cost, 0));
  item.progress = 0; item.started = w.tick; item.n = cells.length;
  return { ok: true, item };
}

// ---------- running it ----------
let areaCache = null, areaKey = '';
function areas(w) {
  const m = w.mind, key = m.built.length + ':' + m.rev;
  if (areaCache && areaKey === key && areaCache.w === w) return areaCache;
  const C = w._C, map = new Int16Array(w.gw * w.gh).fill(-1);
  m.built.forEach((b, i) => { if (b.effects.some((f) => TERRAIN_FX[f] === undefined)) for (const c of cellsFor(w, b, C)) map[c] = i; });
  // distance to water, for "go water"
  const dist = new Int16Array(w.gw * w.gh).fill(999), q = [];
  for (let i = 0; i < w.terr.length; i++) if (w.terr[i] === 1) { dist[i] = 0; q.push(i); }
  for (let k = 0; k < q.length; k++) {
    const i = q[k], x = i % w.gw, y = (i / w.gw) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w.gw || ny >= w.gh) continue;
      const j = ny * w.gw + nx; if (w.terr[j] !== 2 && dist[j] > dist[i] + 1) { dist[j] = dist[i] + 1; q.push(j); }
    }
  }
  areaCache = { w, map, dist }; areaKey = key;
  return areaCache;
}
export function builtAt(w, x, y) {
  const a = areas(w), i = a.map[cellOf(w, x, y, w._C)];
  return i >= 0 ? w.mind.built[i] : null;
}
const has = (b, f) => b && b.effects.includes(f);

function test(v, op, want) {
  if (op === '=') return v === want; if (op === '!=') return v !== want;
  if (op === '<') return v < want; return v > want;
}

// called by the engine for each Minded creature every EVAL_EVERY ticks; sets c.mg (goal), c.mp (pace), c.mw (work), c.mr (rest)
export function evalMind(w, c, ctx) {
  const m = w.mind; c.mg = null; c.mp = 1; c.mw = 0; c.mr = 0;
  // each Minded follows the mind only part of the time: its inherited "listening" (0..1); no world RNG used here
  const h = Math.sin(c.id * 12.9898 + w.tick * 0.0078233) * 43758.5453;
  if (h - Math.floor(h) > (c.ls ?? 0.5)) return;
  const cap = ctx.cap(c.g), L = ctx.light(w);
  let threat = null, td = 1e9, danger = false, kin = 0, crowd = 0, hungriest = null;
  const sense = c.g.sense * (0.55 + 0.45 * L);
  for (const o of ctx.near(c, Math.max(sense, 60))) {
    if (o === c || o.dead) continue;
    const d = Math.hypot(o.x - c.x, o.y - c.y);
    if (d < 60) { crowd++; if (o.m) kin++; }
    if (o.m && d < 25 && (!hungriest || o.e / ctx.cap(o.g) < hungriest.e / ctx.cap(hungriest.g))) hungriest = o;
    if (!o.m && o.g.diet > 0.5 && d < sense && d < td) { td = d; threat = o; }
  }
  if (threat && threat.g.diet > 0.62 && threat.g.size > c.g.size * 0.9) danger = true;
  const b = builtAt(w, c.x, c.y);
  const val = {
    hunger: 1 - c.e / cap, energy: c.e / cap, season: SEAS[ctx.season(w)], night: L < 0.3, threat: !!threat, danger,
    kin_near: kin, crowd, food_here: w.plants[cellOf(w, c.x, c.y, w._C)] / ctx.MAXB, in_water: w.terr[cellOf(w, c.x, c.y, w._C)] === 1,
    nest_dist: Math.hypot(c.x - m.nest.x, c.y - m.nest.y), age_days: c.age / ctx.DAY, in_built: b ? b.name : 'none',
  };
  for (const r of m.rules) {
    let ok = true;
    for (const [k, op, v] of r.when) {
      let have = val[k], want = v;
      if (k === 'in_built' && typeof v === 'string') { want = v.toLowerCase(); have = b && (b.name.toLowerCase() === want || b.effects.includes(want)) ? want : String(have).toLowerCase(); }
      if (!test(have, op, want)) { ok = false; break; }
    }
    if (!ok) continue;
    r.fired++;
    for (const d of r.do) {
      if (d.act === 'pace') c.mp = d.v;
      else if (d.act === 'rest') c.mr = 1;
      else if (d.act === 'work') {
        const p = m.projects.slice().sort((a, b) => Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y))[0];
        if (p) { c.mg = { x: p.x, y: p.y, s: 0.8 }; c.mw = 1; }
      } else if (d.act === 'share') {
        if (hungriest && c.e > cap * 0.5 && hungriest.e < ctx.cap(hungriest.g) * 0.5) {
          const give = Math.min(c.e * 0.12, ctx.cap(hungriest.g) - hungriest.e); c.e -= give; hungriest.e += give * 0.85; m.stats.shared += give;
        }
      } else if (d.act === 'go') {
        const t = target(w, c, d.to, threat, sense, ctx);
        if (t) c.mg = { x: t.x, y: t.y, s: d.s, away: t.away };
      }
    }
    break; // first rule that matches wins
  }
  // instinct: with a meat eater close by, the body's own brain takes over (a "go away" rule still counts)
  if (threat && td < 60 && !(c.mg && c.mg.away)) { c.mg = null; c.mr = 0; c.mw = 0; c.mp = 1; }
}

function target(w, c, to, threat, sense, ctx) {
  const m = w.mind;
  if (to === 'nest') return m.nest;
  if (to === 'kin') { let sx = 0, sy = 0, n = 0; for (const o of ctx.near(c, 120)) if (o.m && o !== c) { sx += o.x; sy += o.y; n++; } return n ? { x: sx / n, y: sy / n } : null; }
  if (to === 'away') return threat ? { x: threat.x, y: threat.y, away: 1 } : null;
  if (to === 'food') {
    let best = null, bv = -1; const r = Math.min(sense, 90);
    for (let k = 0; k < 8; k++) { const an = k * 0.785, x = c.x + Math.cos(an) * r, y = c.y + Math.sin(an) * r; if (x < 0 || y < 0 || x >= w.gw * w._C || y >= w.gh * w._C) continue; const v = w.plants[cellOf(w, x, y, w._C)]; if (v > bv) { bv = v; best = { x, y }; } }
    return best;
  }
  if (to === 'water') {
    const a = areas(w), i = cellOf(w, c.x, c.y, w._C), x = i % w.gw, y = (i / w.gw) | 0; let best = i, bd = a.dist[i];
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w.gw || ny >= w.gh) continue; const j = ny * w.gw + nx; if (a.dist[j] < bd) { bd = a.dist[j]; best = j; } }
    return { x: (best % w.gw + 0.5) * w._C, y: (((best / w.gw) | 0) + 0.5) * w._C };
  }
  const [kind, name] = to.split(':'), n = (name || '').toLowerCase();
  if (kind === 'mark') return m.marks[n] || null;
  if (kind === 'built') { const b = m.built.find((o) => o.name.toLowerCase() === n); return b ? { x: b.x, y: b.y } : null; }
  return null;
}

// steering + pace, applied right after the creature's own brain turned it
export function steer(c) {
  if (c.mr) { c.v = 0; return; }
  if (c.mg) {
    let want = Math.atan2(c.mg.y - c.y, c.mg.x - c.x); if (c.mg.away) want += Math.PI;
    let d = want - c.a; d = Math.atan2(Math.sin(d), Math.cos(d));
    if (!(c.mw && Math.hypot(c.mg.x - c.x, c.mg.y - c.y) < 20)) c.a += clamp(d, -0.2, 0.2) * c.mg.s;
  }
  if (c.mp < 1) c.v *= c.mp;
}

// per tick for a Minded creature (after moving): building work, shelter, store
export function tend(w, c, ctx) {
  const m = w.mind, cap = ctx.cap(c.g);
  if (c.mw && c.e > cap * 0.3) {
    const p = m.projects.find((q) => Math.hypot(q.x - c.x, q.y - c.y) < 30);
    if (p) { const put = MIND.WORK_RATE * c.g.size; c.e -= put; p.progress += put; m.stats.work += put; if (p.progress >= p.cost) finish(w, p, ctx); }
  }
  const b = builtAt(w, c.x, c.y);
  if (b && has(b, 'store')) {
    if (c.e > cap * 0.8) { const put = Math.min(0.25, MIND.STORE_MAX - b.stock); if (put > 0) { c.e -= put; b.stock += put * 0.9; } }
    else if (c.e < cap * 0.3 && b.stock > 0) { const take = Math.min(0.3, b.stock); b.stock -= take; c.e += take; m.stats.fromStore += take; }
  }
}
export const livingCost = (w, c) => { const b = builtAt(w, c.x, c.y); return MIND.BRAIN * (has(b, 'shelter') ? 0.7 : 1); };
export const hiddenFrom = (w, viewer, o) => o.m && !viewer.m && has(builtAt(w, o.x, o.y), 'den');
export const slowedBy = (w, c) => !c.m && has(builtAt(w, c.x, c.y), 'thorns');

function finish(w, p, ctx) {
  const m = w.mind, C = w._C, cells = cellsFor(w, p, C);
  const terr = p.effects.find((f) => TERRAIN_FX[f] !== undefined);
  let changed = 0;
  for (const i of cells) {
    if (terr) {
      const want = TERRAIN_FX[terr];
      if (terr === 'clear' && w.terr[i] !== 2) continue;
      if (terr === 'fill' && w.terr[i] !== 1) continue;
      if ((terr === 'dig' || terr === 'pile') && w.terr[i] !== 0) continue;
      w.terr[i] = want; changed++;
      if (want) { w.plants[i] = 0; w.fert[i] = 0; } else { w.fert[i] = Math.max(w.fert[i], 0.3); }
    }
    if (p.effects.includes('sow') && w.terr[i] === 0) w.fert[i] = Math.min(1, w.fert[i] + 0.3);
  }
  m.cellsUsed += changed;
  if (terr === 'pile') for (const c of w.creatures) if (w.terr[cellOf(w, c.x, c.y, C)] === 2) { // nobody gets stuck inside new rock
    for (let r = 1; r < 6; r++) { let done = false; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) { const x = c.x + dx * r * C, y = c.y + dy * r * C; if (x > 4 && y > 4 && x < w.gw * C - 4 && y < w.gh * C - 4 && w.terr[cellOf(w, x, y, C)] !== 2) { c.x = x; c.y = y; done = true; break; } } if (done) break; }
  }
  m.projects = m.projects.filter((q) => q !== p);
  const b = { name: p.name, why: p.why, effects: p.effects, shape: p.shape, x: p.x, y: p.y, ...(p.x2 !== undefined ? { x2: p.x2, y2: p.y2 } : {}), done: w.tick, n: cells.length, stock: 0 };
  if (p.effects.some((f) => TERRAIN_FX[f] === undefined) || !terr) {
    m.built.push(b);
    if (m.built.length > MIND.MAX_BUILT) m.built.shift();
  } else m.done.push(b); // pure land changes leave the list of places but stay in the land
  if (m.done.length > 30) m.done.shift();
  m.rev++;
  ctx.event(w, 'built', 6, `The Minded finished ${p.name}: ${p.effects.map((f) => f === 'dig' ? 'a new pond' : f === 'pile' ? 'a stone wall' : f === 'fill' ? 'new land' : f === 'clear' ? 'a cleared path' : f === 'sow' ? 'richer ground' : f === 'den' ? 'a hiding den' : f === 'shelter' ? 'a shelter' : f === 'store' ? 'a food store' : 'a thorn hedge').join(' + ')} ${ctx.place(w, p.x, p.y)}`, { x: p.x, y: p.y });
  m.log.push({ t: w.tick, text: `Finished ${p.name}` });
}

// wake a band: the n members of the most common species nearest its centre (used to make the twin, and again
// when every Minded died: the mind keeps its journal, rules and places; Vachie, 2026-12-16: "Wakes a new band")
export function wakeBand(w, n, spId) {
  const alive = Object.values(w.species).filter((s) => s.died === null && s.count > 0).sort((a, b) => b.count - a.count);
  const sp = spId ? w.species[spId] : alive[0];
  const all = w.creatures.filter((c) => c.sp === sp.id);
  let cx = 0, cy = 0; for (const c of all) { cx += c.x; cy += c.y; } cx /= all.length; cy /= all.length;
  const mem = all.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy)).slice(0, n);
  let x = 0, y = 0; for (const c of mem) { c.m = 1; c.ls = 0.5; x += c.x; y += c.y; }
  return { sp, mem, all, nest: { x: Math.round(x / mem.length), y: Math.round(y / mem.length) } };
}

export function newMind(w, nest) {
  return { born: w.tick, nest, rules: [], projects: [], built: [], done: [], marks: {}, journal: '', thoughts: [], wishes: [], log: [],
    cellsUsed: 0, rev: 0, stats: { shared: 0, work: 0, fromStore: 0 }, alive: 1, thinks: 0, lives: 1 };
}
