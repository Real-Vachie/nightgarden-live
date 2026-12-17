import { CFG, step, deserialize, light, calendar, radius, genomeDistance } from './engine.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hsl = (h, s = 55, l = 62, a = 1) => `hsla(${h | 0},${s}%,${l}%,${a})`;
const dayOf = (t) => (t / CFG.DAY + 1).toFixed(0);
// two gardens: the wild one (data/) and the twin where one family line has a mind (data/twin/, ?g=twin)
const TWIN = new URLSearchParams(location.search).get('g') === 'twin', BASE = TWIN ? 'data/twin/' : 'data/';
$(TWIN ? '#g-twin' : '#g-wild').classList.add('on');
if (TWIN) { $('#mindtab').hidden = false; document.title = 'Nightgarden: the Minded'; }

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(url + ' ' + r.status);
  if (!url.endsWith('.gz')) return r.json();
  const buf = await r.arrayBuffer(), b = new Uint8Array(buf);
  if (b[0] === 0x1f && b[1] === 0x8b) {
    const ds = new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip')));
    return JSON.parse(await ds.text());
  }
  return JSON.parse(new TextDecoder().decode(b)); // server already unpacked it
}

// ---------- tabs ----------
for (const b of document.querySelectorAll('nav button')) b.onclick = () => showTab(b.dataset.tab);
function showTab(t) {
  for (const b of document.querySelectorAll('nav button')) b.classList.toggle('on', b.dataset.tab === t);
  for (const s of document.querySelectorAll('main > section')) s.classList.toggle('on', s.id === t);
  if (t === 'tree') drawTree();
  if (t === 'mind') drawMind();
  history.replaceState(null, '', '#' + t);
}

// ---------- watch ----------
const cv = $('#view'), ctx = cv.getContext('2d');
let W = null, terrainCv = null, plantCv = null, plantImg = null;
let tour = innerWidth < 700, tourAt = 0, speed = 4, paused = false, follow = null, highlight = null, acc = 0, cam = { x: CFG.W / 2, y: CFG.H / 2, z: 1 };

function hslRgb(h, s, l) {
  s /= 100; l /= 100; const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}
function buildTerrain() {
  terrainCv = document.createElement('canvas'); terrainCv.width = CFG.W; terrainCv.height = CFG.H;
  const t = terrainCv.getContext('2d'), C = CFG.CELL;
  const small = document.createElement('canvas'); small.width = W.gw; small.height = W.gh;
  const sc = small.getContext('2d'), img = sc.createImageData(W.gw, W.gh);
  for (let y = 0; y < W.gh; y++) for (let x = 0; x < W.gw; x++) {
    const i = y * W.gw + x, k = W.terr[i], f = W.fert[i];
    let c;
    if (k === 1) {
      let deep = 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) { const nx = x + dx, ny = y + dy; if (nx >= 0 && ny >= 0 && nx < W.gw && ny < W.gh && W.terr[ny * W.gw + nx] === 1) deep++; }
      c = hslRgb(205, 48, 34 - deep * 1.8);
    } else if (k === 2) c = hslRgb(30, 6, 36 + ((x * 7 + y * 13) % 5));
    else c = hslRgb(38 + f * 30, 26 + f * 14, 19 + f * 5);
    img.data.set([c[0], c[1], c[2], 255], i * 4);
  }
  sc.putImageData(img, 0, 0);
  t.imageSmoothingEnabled = true; t.imageSmoothingQuality = 'high';
  t.drawImage(small, 0, 0, CFG.W, CFG.H);
  // texture: soft speckles, pebbles on rock, ripples on water
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 9000; n++) { const x = rnd() * CFG.W, y = rnd() * CFG.H; t.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,.035)' : 'rgba(0,0,0,.06)'; t.fillRect(x, y, 2 + rnd() * 3, 2 + rnd() * 3); }
  for (let i = 0; i < W.gw * W.gh; i++) {
    const x = (i % W.gw) * C, y = ((i / W.gw) | 0) * C;
    if (W.terr[i] === 2 && rnd() < 0.5) { t.fillStyle = `rgba(210,205,195,${0.08 + rnd() * 0.1})`; t.beginPath(); t.ellipse(x + rnd() * C, y + rnd() * C, 3 + rnd() * 5, 2 + rnd() * 4, rnd() * 3, 0, 7); t.fill(); }
    if (W.terr[i] === 1 && rnd() < 0.12) { t.strokeStyle = 'rgba(180,220,255,.10)'; t.lineWidth = 1.5; t.beginPath(); t.arc(x + rnd() * C, y + rnd() * C, 4 + rnd() * 4, 0.3, 2.6); t.stroke(); }
  }
  plantCv = document.createElement('canvas'); plantCv.width = W.gw; plantCv.height = W.gh;
  plantImg = plantCv.getContext('2d').createImageData(W.gw, W.gh);
}
function drawPlants() {
  const d = plantImg.data;
  for (let i = 0; i < W.plants.length; i++) {
    const v = W.plants[i] / CFG.MAXB;
    d[i * 4] = 70 + 40 * (1 - v); d[i * 4 + 1] = 150 + 50 * v; d[i * 4 + 2] = 70; d[i * 4 + 3] = Math.min(255, v * 230);
  }
  plantCv.getContext('2d').putImageData(plantImg, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(plantCv, 0, 0, CFG.W, CFG.H);
}
function drawCreature(c, L, dim) {
  const g = c.g, r = radius(g) * 1.35, hunter = g.diet > 0.62, mid = g.diet > 0.35;
  const sp = W.species[c.sp], col = sp ? (sp.color ?? sp.hue) : g.hue;
  ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(c.a); ctx.globalAlpha = dim ? 0.25 : 1;
  // legs
  const ph = (c.age * c.v * 0.35) % 6.283, lg = r * 0.75;
  ctx.strokeStyle = hsl(col, 30, 30); ctx.lineWidth = Math.max(1, r * 0.18); ctx.lineCap = 'round';
  for (const s of [-1, 1]) for (const o of [-0.35, 0.35]) {
    const sw = Math.sin(ph + (s > 0 ? 0 : 3.14) + o * 4) * r * 0.3 * Math.min(1, c.v * 2);
    ctx.beginPath(); ctx.moveTo(o * r, s * r * 0.5); ctx.lineTo(o * r + sw, s * (r * 0.5 + lg)); ctx.stroke();
  }
  // body
  ctx.fillStyle = hsl(col, hunter ? 50 : 58, hunter ? 50 : 64);
  ctx.beginPath();
  if (hunter) { ctx.moveTo(r * 1.5, 0); ctx.quadraticCurveTo(r * 0.6, -r * 1.05, -r * 1.1, -r * 0.6); ctx.lineTo(-r * 1.1, r * 0.6); ctx.quadraticCurveTo(r * 0.6, r * 1.05, r * 1.5, 0); }
  else ctx.ellipse(0, 0, r * 1.2, r * (mid ? 0.85 : 0.95), 0, 0, 7);
  ctx.fill();
  ctx.fillStyle = hsl(col, 40, hunter ? 36 : 50, 0.7);
  ctx.beginPath(); ctx.ellipse(-r * 0.2, 0, r * 0.55, r * 0.4, 0, 0, 7); ctx.fill();
  // eyes (glow a little at night)
  const night = 1 - L;
  for (const s of [-1, 1]) {
    ctx.fillStyle = night > 0.5 ? `rgba(255,240,170,${0.6 + night * 0.4})` : '#fff';
    ctx.beginPath(); ctx.arc(r * 0.7, s * r * 0.38, Math.max(1.2, r * 0.24), 0, 7); ctx.fill();
    ctx.fillStyle = '#1a1a22'; ctx.beginPath(); ctx.arc(r * 0.78, s * r * 0.38, Math.max(0.7, r * 0.12), 0, 7); ctx.fill();
  }
  if (c.atk) { ctx.strokeStyle = 'rgba(255,120,100,.9)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(0, 0, r * 1.8, -0.6, 0.6); ctx.stroke(); }
  ctx.restore();
}
function render() {
  if (!W) return;
  const L = light(W);
  if (tour && (!follow || follow.dead || performance.now() - tourAt > 20000)) pickTour();
  if (follow) { if (follow.dead) { setFollow(null); } else { cam.x += (follow.x - cam.x) * 0.15; cam.y += (follow.y - cam.y) * 0.15; cam.z += (2.6 - cam.z) * 0.08; } }
  else { cam.x += (CFG.W / 2 - cam.x) * 0.1; cam.y += (CFG.H / 2 - cam.y) * 0.1; cam.z += (1 - cam.z) * 0.1; }
  const z = cam.z, ox = Math.min(Math.max(cam.x - CFG.W / 2 / z, 0), CFG.W - CFG.W / z), oy = Math.min(Math.max(cam.y - CFG.H / 2 / z, 0), CFG.H - CFG.H / z);
  ctx.setTransform(z, 0, 0, z, -ox * z, -oy * z);
  ctx.drawImage(terrainCv, 0, 0);
  drawPlants();
  ctx.fillStyle = 'rgba(190,120,110,.55)';
  for (const k of W.carcasses) { ctx.beginPath(); ctx.arc(k.x, k.y, 2 + Math.min(4, k.e / 6), 0, 7); ctx.fill(); }
  if (W.mind) drawPlaces(z);
  for (const c of W.creatures) drawCreature(c, L, highlight && c.sp !== highlight);
  if (W.mind) { ctx.strokeStyle = 'rgba(231,180,106,.75)'; ctx.lineWidth = 1.2 / Math.sqrt(z); for (const c of W.creatures) if (c.m) { ctx.beginPath(); ctx.arc(c.x, c.y, radius(c.g) * 1.35 * 1.9, 0, 7); ctx.stroke(); } }
  if (follow) { ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 1.5 / z; ctx.beginPath(); ctx.arc(follow.x, follow.y, radius(follow.g) * 2.2, 0, 7); ctx.stroke(); }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (L < 0.95) { ctx.fillStyle = `rgba(8,12,38,${(1 - L) * 0.55})`; ctx.fillRect(0, 0, CFG.W, CFG.H); }
  const cal = calendar(W);
  const alive = Object.values(W.species).filter((s) => s.died === null).length;
  $('#hud').innerHTML = `<b>Year ${cal.year} · ${cal.season} · day ${cal.day}</b> ${L > 0.6 ? '☀' : L > 0.25 ? '◐' : '☾'}<br>${W.creatures.length} creatures · ${alive} species${paused ? ' · paused' : ''}`;
}
let lastPanel = 0;
function loop(ts) {
  if (W && !paused) {
    acc += speed / 2; // x1 = 30 ticks a second at 60 fps
    const t0 = performance.now();
    while (acc >= 1) { step(W); acc -= 1; if (performance.now() - t0 > 28) { acc = 0; break; } }
  }
  render();
  if (ts - lastPanel > 700) { lastPanel = ts; drawSpecies(); drawFollow(); }
  requestAnimationFrame(loop);
}
for (const b of document.querySelectorAll('[data-speed]')) b.onclick = () => {
  speed = +b.dataset.speed; for (const o of document.querySelectorAll('[data-speed]')) o.classList.toggle('on', o === b);
  if (paused) $('#pause').click();
};
$('#pause').onclick = () => { paused = !paused; $('#pause').textContent = paused ? '▶' : '⏸'; };
$('#tour').onclick = () => setTour(!tour);
$('#overview').onclick = () => { if (tour) setTour(false); setFollow(null); highlight = null; drawSpecies(true); };
$('#full').onclick = () => { const el = $('.stage'); (document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen?.())?.catch?.(() => {}); };
cv.addEventListener('click', (ev) => {
  if (!W) return;
  const rc = cv.getBoundingClientRect(), z = cam.z;
  const ox = Math.min(Math.max(cam.x - CFG.W / 2 / z, 0), CFG.W - CFG.W / z), oy = Math.min(Math.max(cam.y - CFG.H / 2 / z, 0), CFG.H - CFG.H / z);
  const x = (ev.clientX - rc.left) / rc.width * CFG.W / z + ox, y = (ev.clientY - rc.top) / rc.height * CFG.H / z + oy;
  let best = null, bd = 30 * 30;
  for (const c of W.creatures) { const d = (c.x - x) ** 2 + (c.y - y) ** 2; if (d < bd) { bd = d; best = c; } }
  if (tour && best) setTour(false);
  setFollow(best);
});
function setFollow(c) { follow = c; drawFollow(); }
function pickTour() {
  if (!W || !W.creatures.length) return;
  // prefer something with a story: hunters, rare species, old ones
  const counts = {}; for (const c of W.creatures) counts[c.sp] = (counts[c.sp] || 0) + 1;
  let best = null, bs = -1;
  for (let k = 0; k < 25; k++) {
    const c = W.creatures[(Math.random() * W.creatures.length) | 0];
    const s = (c.g.diet > 0.5 ? 3 : 0) + 2 / Math.sqrt(counts[c.sp]) + c.age / 20000 + Math.random();
    if (s > bs) { bs = s; best = c; }
  }
  tourAt = performance.now(); follow = best; drawFollow();
}
function setTour(on) { tour = on; $('#tour').classList.toggle('on', on); if (on) pickTour(); else setFollow(null); }

function speciesRowHTML(s) {
  return `<span class="dot" style="background:${hsl(s.hue)}"></span><span><b>${esc(s.nick)}</b> <small>${esc(s.name)}s</small></span><small>${s.count}</small>`;
}
let lastSpKey = '';
function drawSpecies(force) {
  if (!W) return;
  const counts = {}; for (const c of W.creatures) counts[c.sp] = (counts[c.sp] || 0) + 1;
  const list = Object.values(W.species).filter((s) => counts[s.id]).map((s) => ({ ...s, count: counts[s.id] })).sort((a, b) => b.count - a.count);
  const key = list.map((s) => s.id + ':' + s.count).join(',') + highlight;
  if (key === lastSpKey && !force) return; lastSpKey = key;
  $('#splist').innerHTML = list.map((s) => `<div class="sprow${s.id === highlight ? ' on' : ''}" data-sp="${s.id}">${speciesRowHTML(s)}</div>`).join('') || '<div class="note">Nobody right now.</div>';
  for (const r of document.querySelectorAll('#splist .sprow')) r.onclick = () => { const id = +r.dataset.sp; highlight = highlight === id ? null : id; drawSpecies(true); };
}
// the Minded's places: nest, finished places (solid) and projects being built (dashed, with how far along)
const FX_ICON = { den: '◐', shelter: '⌂', store: '▣', thorns: '✶', sow: '❀', dig: '≈', pile: '▲', fill: '▭', clear: '·' };
function drawPlaces(z) {
  const m = W.mind, C = CFG.CELL;
  const box = (p, dashed, label) => {
    const r = p.shape === 'spot' ? C * 0.7 : C * 1.6;
    ctx.save(); ctx.setLineDash(dashed ? [5, 4] : []); ctx.strokeStyle = dashed ? 'rgba(231,180,106,.7)' : 'rgba(231,180,106,.95)'; ctx.lineWidth = 2 / Math.sqrt(z);
    if (p.shape === 'line') { ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x2, p.y2); ctx.stroke(); } else ctx.strokeRect(p.x - r, p.y - r, r * 2, r * 2);
    ctx.restore();
    ctx.fillStyle = 'rgba(255,236,200,.95)'; ctx.font = `${Math.max(9, 13 / Math.sqrt(z))}px system-ui`; ctx.textAlign = 'center';
    ctx.fillText(`${p.effects.map((f) => FX_ICON[f] || '').join('')} ${label}`, p.x, p.y - (p.shape === 'spot' ? C : C * 2) - 2);
  };
  for (const b of m.built) box(b, false, b.name);
  for (const p of m.projects) box(p, true, `${p.name} ${Math.round(p.progress / p.cost * 100)}%`);
  ctx.fillStyle = 'rgba(231,180,106,.9)'; ctx.beginPath(); ctx.arc(m.nest.x, m.nest.y, 5, 0, 7); ctx.fill();
  ctx.font = '12px system-ui'; ctx.textAlign = 'center'; ctx.fillText('nest', m.nest.x, m.nest.y + 17);
}

// ---------- mind ----------
const SAY_ACT = (d) => d.act === 'go' ? `go ${d.to === 'away' ? 'away from meat eaters' : 'to ' + d.to.replace(':', ' ')}` : d.act === 'pace' ? `walk at ${Math.round(d.v * 100)}% speed` : d.act === 'rest' ? 'stand still and rest' : d.act === 'work' ? 'go and build' : 'share food with hungry kin';
const SAY_COND = ([k, op, v]) => `${k.replace('_', ' ')} ${op} ${v}`;
async function drawMind() {
  const el = $('#mindbody'); if (!W || !W.mind) { el.innerHTML = '<div class="empty">The mind has not woken yet.</div>'; return; }
  const m = W.mind, mem = W.creatures.filter((c) => c.m);
  const listen = mem.length ? Math.round(mem.reduce((a, c) => a + (c.ls ?? 0.5), 0) / mem.length * 100) : 0;
  let wild = null; try { wild = await getJSON('data/nights/index.json'); } catch {}
  const th = m.thoughts.slice().reverse();
  el.innerHTML = `<div class="kicker">The twin garden</div><h2 class="headline">${m.alive ? `The Minded: ${mem.length} alive` : 'The Minded are gone'}</h2>
    <p>This garden started as an exact copy of the wild one. Then ${m.from.count} of the ${esc(m.from.nick)} woke up with a shared mind: two small AIs that think a few times a night. The <b style="color:var(--warm)">Dreamer</b> imagines, the <b style="color:#8fb8f0">Judge</b> checks the numbers and decides. Their rules nudge every Minded (gold rings), and they can build: ponds, walls, dens, food stores. Each Minded listens only part of the time, and how much it listens is passed on to its babies, so good advice spreads and bad advice gets ignored. Minds are rare and costly: each Minded needs 25% more food to live, and the mind can hold at most 40.</p>
    <div class="tiles">${tile(mem.length, 'Minded alive')}${tile(m.peak || mem.length, 'most at once')}${tile(listen + '%', 'listening to the mind')}${tile(m.thinks, 'times it thought')}${tile(m.lives || 1, (m.lives || 1) > 1 ? 'lives (woke again)' : 'life so far')}${tile(m.built.length + m.done.length, 'things built')}${tile(m.wishes.length, 'wishes')}</div>
    <div class="mindgrid"><div class="card"><h3>What it thought (newest first)</h3>${th.map((t) => `<div class="think"><small class="note">${esc(t.when)}</small>${t.alarm ? `<span class="badge">alarm: ${t.alarm.from} → ${t.alarm.to}</span>` : ''}
      <div class="who">Dreamer</div><p>${esc(t.dream)}</p>${t.judge ? `<div class="who j">Judge</div><p>${esc(t.judge)}</p>` : ''}
      <ul>${t.applied.map((a) => `<li>${esc(a)}</li>`).join('')}${t.dropped.map((d) => `<li class="no">✗ ${esc(d.what)}: ${esc(d.why)}</li>`).join('')}</ul></div>`).join('') || '<div class="note">Not yet.</div>'}</div>
    <div><div class="card"><h3>Its rules now (first that fits wins)</h3>${m.rules.map((r) => `<div class="rule"><b>${esc(r.name)}</b>${r.when.length ? 'when ' + esc(r.when.map(SAY_COND).join(' and ')) : 'always'}: ${esc(r.do.map(SAY_ACT).join(', '))}<br><small>${esc(r.why)}</small></div>`).join('') || '<div class="note">None yet.</div>'}</div>
    <div class="card" style="margin-top:14px"><h3>Built and building</h3>${[...m.projects.map((p) => `<div class="rule"><b>${esc(p.name)} · ${Math.round(p.progress / p.cost * 100)}%</b>${esc(p.effects.join(' + '))}<br><small>${esc(p.why)}</small></div>`), ...m.built.map((b) => `<div class="rule"><b>${esc(b.name)} ✓</b>${esc(b.effects.join(' + '))}<br><small>${esc(b.why)}</small></div>`), ...m.done.map((b) => `<div class="rule"><b>${esc(b.name)} ✓</b>${esc(b.effects.join(' + '))} (land changed)</div>`)].join('') || '<div class="note">Nothing yet.</div>'}
      <p class="note">Land changed so far: ${m.cellsUsed} of 160 squares.</p></div>
    <div class="card" style="margin-top:14px"><h3>Wishes</h3><div class="note" style="margin-bottom:6px">Things it wanted to do that its rule language can't do yet.</div>${m.wishes.slice().reverse().map((x) => `<div class="rule">${esc(x.text)}</div>`).join('') || '<div class="note">None yet.</div>'}</div>
    <div class="card" style="margin-top:14px"><h3>Its journal</h3><div class="journal">${esc(m.journal || 'Empty.')}</div></div></div></div>
    ${wild && wild.nights[0] ? `<p class="note" style="margin-top:14px">Meanwhile in the <a href="./">wild garden</a>: ${esc(wild.nights[0].headline)}</p>` : ''}`;
}

const GENE_INFO = [['size', 'Size', 0.5, 3], ['speed', 'Speed', 0.2, 2], ['sense', 'Sight', 30, 220], ['diet', 'Meat eating', 0, 1], ['birth', 'Baby share', 0.2, 0.7], ['matur', 'Waits until full', 0.45, 0.95]];
function drawFollow() {
  const el = $('#followcard');
  if (!follow) { el.innerHTML = '<h3>Creature</h3><div class="note">Tap a creature to follow it. Tap a species to light it up.</div>'; return; }
  const c = follow, s = W.species[c.sp] || { nick: '?', name: '', hue: c.g.hue }, cap = 40 * Math.pow(c.g.size, 1.4) + 10;
  const diet = c.g.diet > 0.62 ? 'hunts other creatures' : c.g.diet > 0.35 ? 'eats plants and meat' : 'eats plants';
  el.innerHTML = `<h3>Creature #${c.id}${c.dead ? ' (gone)' : ''}</h3>
    <div style="margin-bottom:8px"><span class="dot" style="background:${hsl(s.hue)}"></span> a <b>${esc(s.nick)}</b> (${esc(s.name)}), ${diet}.<br>
    <span class="note">Generation ${c.gen} · ${(c.age / CFG.DAY).toFixed(1)} days old · ${c.kids} babies${c.kills ? ` · ${c.kills} caught` : ''}</span></div>
    <div class="genes"><span>Energy</span><span class="bar"><i style="width:${Math.max(0, Math.min(100, c.e / cap * 100))}%;background:var(--warm)"></i></span>
    ${GENE_INFO.map(([k, n, lo, hi]) => `<span>${n}</span><span class="bar"><i style="width:${(c.g[k] - lo) / (hi - lo) * 100}%"></i></span>`).join('')}</div>`;
}

// ---------- recap ----------
let NIGHTS = [], NIGHT_CACHE = {};
function tile(v, label) { return `<div class="tile"><b>${esc(v)}</b><span>${esc(label)}</span></div>`; }
function chartSVG(points, spInfo) {
  if (!points || points.length < 2) return '<div class="note">Not enough data for a chart.</div>';
  const totals = {}; for (const p of points) for (const id in p.c) totals[id] = (totals[id] || 0) + p.c[id];
  const top = Object.keys(totals).sort((a, b) => totals[b] - totals[a]).slice(0, 8);
  const Wd = 900, Hd = 260, t0 = points[0].t, t1 = points.at(-1).t;
  const maxTot = Math.max(...points.map((p) => Object.values(p.c).reduce((a, b) => a + b, 0)), 1);
  const X = (t) => (t - t0) / Math.max(1, t1 - t0) * Wd, Y = (v) => Hd - v / maxTot * (Hd - 10);
  const layers = [...top, 'other']; const base = points.map(() => 0); let paths = '';
  for (const id of layers) {
    const vals = points.map((p) => id === 'other' ? Object.entries(p.c).filter(([k]) => !top.includes(k)).reduce((a, [, v]) => a + v, 0) : (p.c[id] || 0));
    const upper = points.map((p, i) => [X(p.t), Y(base[i] + vals[i])]), lower = points.map((p, i) => [X(p.t), Y(base[i])]).reverse();
    vals.forEach((v, i) => base[i] += v);
    const info = spInfo[id], col = id === 'other' ? '#4a5870' : hsl(info ? info.hue : 0, 50, 60, 0.85);
    paths += `<path d="M${upper.map((p) => p.map((v) => v.toFixed(1)).join(',')).join('L')}L${lower.map((p) => p.map((v) => v.toFixed(1)).join(',')).join('L')}Z" fill="${col}" stroke="#0d1420" stroke-width=".5"><title>${esc(id === 'other' ? 'others' : info ? info.nick : id)}</title></path>`;
  }
  const legend = layers.map((id) => { const info = spInfo[id]; return `<span><span class="dot" style="background:${id === 'other' ? '#4a5870' : hsl(info ? info.hue : 0, 50, 60)}"></span> ${esc(id === 'other' ? 'others' : info ? info.nick : id)}</span>`; }).join('');
  return `<svg viewBox="0 0 ${Wd} ${Hd + 22}" role="img" aria-label="Population by species">${paths}
    <line x1="0" x2="${Wd}" y1="${Hd}" y2="${Hd}" stroke="#2a3a55"/>
    <text x="0" y="${Hd + 16}" fill="#93a3ba" font-size="12">day ${dayOf(t0)}</text><text x="${Wd}" y="${Hd + 16}" fill="#93a3ba" font-size="12" text-anchor="end">day ${dayOf(t1)}</text>
    <text x="4" y="14" fill="#93a3ba" font-size="12">${maxTot} creatures</text></svg><div class="legend">${legend}</div>`;
}
async function showNight(date) {
  const body = $('#recapbody');
  try {
    const n = NIGHT_CACHE[date] || (NIGHT_CACHE[date] = await getJSON(`${BASE}nights/${date}.json`));
    const st = n.stats;
    body.innerHTML = `<div class="kicker">Night of ${esc(n.date)} · ${esc(n.span)}</div>
      <h2 class="headline">${esc(n.headline)}</h2><p>${esc(n.paragraph)}</p>
      ${n.moment ? `<p><button class="btn" id="moment">▶ Watch the moment</button> <span class="note">${esc(n.moment.text)}</span></p>` : ''}
      <div class="tiles">${tile(st.days, 'days went by')}${tile(st.generations, 'generations')}${tile(st.births.toLocaleString(), 'babies born')}${tile(st.popEnd, 'creatures now')}${tile(st.speciesEnd, 'species now')}${tile('+' + st.newSpecies + ' / −' + st.extinct, 'species new / lost')}</div>
      <div class="card chart"><h3>Who lived here tonight</h3>${chartSVG(n.chart, n.spInfo)}</div>
      ${n.records && n.records.length ? `<div class="card" style="margin-top:14px"><h3>Records</h3><ul class="events">${n.records.map((r) => `<li><small>${esc(r.label)}</small><span>${esc(r.text)}</span></li>`).join('')}</ul></div>` : ''}
      <div class="card" style="margin-top:14px"><h3>What happened</h3><ul class="events">${n.events.map((e) => `<li><small>Year ${e.year} ${esc(e.season)}</small><span>${esc(e.text)}</span></li>`).join('') || '<li><small></small><span>Nothing big. A quiet night.</span></li>'}</ul></div>`;
    const mb = $('#moment');
    if (mb) mb.onclick = async () => {
      mb.disabled = true; mb.textContent = 'Loading…';
      try { await loadWorld(`${BASE}${n.moment.file}`); $('#watchnote').textContent = `Replaying from just before: ${n.moment.text}. Same start as the real night; small details can turn out differently.`; showTab('watch'); }
      catch (e) { mb.textContent = 'Could not load the moment'; }
    };
  } catch (e) { body.innerHTML = '<div class="empty">No recap yet. The first night runs at 2 am.</div>'; }
}
async function loadNights() {
  try { NIGHTS = (await getJSON(`${BASE}nights/index.json`)).nights || []; } catch { NIGHTS = []; }
  $('#nightlist').innerHTML = NIGHTS.map((n) => `<a href="#" data-date="${esc(n.date)}">${esc(n.headline)}<small>${esc(n.date)} · ${esc(n.span)}</small></a>`).join('') || '<div class="empty">No nights yet.</div>';
  for (const a of document.querySelectorAll('#nightlist a')) a.onclick = (e) => { e.preventDefault(); showNight(a.dataset.date); showTab('recap'); };
  if (NIGHTS.length) showNight(NIGHTS[0].date);
}

// ---------- family tree ----------
function drawTree() {
  if (!W) return;
  const sp = Object.values(W.species).filter((s) => s.peak >= 15 || s.died === null);
  const kids = {}; for (const s of sp) { const p = sp.find((o) => o.id === s.parent) ? s.parent : 0; (kids[p] = kids[p] || []).push(s); }
  const order = []; const walk = (p, depth) => { for (const s of (kids[p] || []).sort((a, b) => a.born - b.born)) { order.push(s); walk(s.id, depth + 1); } }; walk(0, 0);
  const row = 16, Wd = 900, now = W.tick, X = (t) => 150 + t / Math.max(1, now) * (Wd - 160);
  const yOf = {}; order.forEach((s, i) => yOf[s.id] = 20 + i * row);
  let out = '';
  for (const s of order) {
    const y = yOf[s.id], x0 = X(s.born), x1 = X(s.died === null ? now : s.died), alive = s.died === null;
    if (s.parent && yOf[s.parent] !== undefined) out += `<path d="M${x0},${yOf[s.parent]}V${y}" stroke="${hsl(s.hue, 30, 50, .6)}" fill="none"/>`;
    out += `<rect data-sp="${s.id}" x="${x0}" y="${y - 5}" width="${Math.max(2, x1 - x0)}" height="10" rx="4" fill="${hsl(s.hue, alive ? 55 : 25, alive ? 62 : 42)}" style="cursor:pointer"><title>${esc(s.nick)}</title></rect>`;
    out += `<text x="140" y="${y + 4}" fill="${alive ? '#e6edf6' : '#6d7d95'}" font-size="11" text-anchor="end">${esc(s.nick)}${alive ? ' ●' : ''}</text>`;
  }
  const H = 30 + order.length * row;
  out += `<text x="150" y="${H}" fill="#93a3ba" font-size="11">day 1</text><text x="${Wd - 10}" y="${H}" fill="#93a3ba" font-size="11" text-anchor="end">today (day ${dayOf(now)})</text>`;
  $('#treebody').innerHTML = `<svg viewBox="0 0 ${Wd} ${H + 8}" style="min-width:600px">${out}</svg>`;
  for (const r of document.querySelectorAll('#treebody rect')) r.onclick = () => {
    const s = W.species[r.dataset.sp], par = W.species[s.parent];
    $('#treeinfo').innerHTML = `<h3>${esc(s.nick)}</h3><p><span class="dot" style="background:${hsl(s.hue)}"></span> ${esc(s.name)}s, first seen ${esc(s.where)} on day ${dayOf(s.born)}${par ? `, branched off from the ${esc(par.nick)}` : ', one of the first settlers'}.
      ${s.died === null ? `Alive now: ${s.count}.` : `Died out on day ${dayOf(s.died)}.`} Most at once: ${s.peak}. Furthest generation: ${s.maxGen}.${s.kills ? ` Caught ${s.kills} other creatures.` : ''}</p>`;
  };
}

// ---------- start ----------
async function loadWorld(url) {
  W = deserialize(await getJSON(url));
  follow = null; highlight = null; buildTerrain(); $('#tour').classList.toggle('on', tour); drawSpecies(true); drawFollow();
}
(async () => {
  try { await loadWorld(`${BASE}world.json.gz`); }
  catch (e) { $('#hud').textContent = TWIN ? 'The Minded garden starts with tonight\'s run. Come back in the morning.' : 'The garden could not load. Try again in a minute.'; console.error(e); }
  requestAnimationFrame(loop);
  loadNights();
  const t = location.hash.slice(1); if (['recap', 'tree', 'nights'].includes(t) || (TWIN && t === 'mind')) showTab(t);
})();
