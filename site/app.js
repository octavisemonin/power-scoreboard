'use strict';
{
// Capacity factors: https://en.wikipedia.org/wiki/Capacity_factor unless noted.
// A technology missing here is counted at 100% and marked with * on the page.
const CF = {
  'Solar Photovoltaic': 0.269, // https://atb.nrel.gov/electricity/2024b/utility-scale_pv
  'Batteries': 0.125, // assume a 3h battery (the average of all projects as of March 2026 was 2.5h)
  'Onshore Wind Turbine': 0.458, // https://atb.nrel.gov/electricity/2024b/land-based_wind
  'Offshore Wind Turbine': 0.464, // https://atb.nrel.gov/electricity/2024b/offshore_wind
  'Natural Gas Fired Combined Cycle': 0.60, // https://www.eia.gov/todayinenergy/detail.php?id=48036
  'Natural Gas Fired Combustion Turbine': 0.118,
  'Natural Gas Steam Turbine': 0.137,
  'Natural Gas Internal Combustion Engine': 0.099,
  'Conventional Steam Coal': 0.54,
  'Petroleum Liquids': 0.139,
  'Nuclear': 0.926,
  'Geothermal': 0.773,
  'Conventional Hydroelectric': 0.428,
  'Wood/Wood Waste Biomass': 0.493,
  'Municipal Solid Waste': 0.733,
};
// Stack order matters: neighbouring colours were checked for colour-blind readers.
const FAMILIES = ['Solar', 'Batteries', 'Wind', 'Gas', 'Hydro', 'Nuclear', 'Coal', 'Other'];
const TOP = 16, START_YEAR = 1945, NEAR_YEARS = 10, MAX_COMPARE = 3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const { c, ...rest } = props, n = Object.assign(document.createElement(tag), rest);
  if (c) n.style.setProperty('--c', c);
  n.append(...kids);
  return n;
};
const svg = (tag, attrs, text) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (text != null) n.textContent = text;
  return n;
};
const family = t =>
  /^Solar/.test(t) ? 'Solar' : /Batter/.test(t) ? 'Batteries' : /Wind/.test(t) ? 'Wind' :
  /Natural Gas/.test(t) ? 'Gas' : /Hydro/.test(t) ? 'Hydro' : /Nuclear/.test(t) ? 'Nuclear' :
  /Coal/.test(t) ? 'Coal' : 'Other';
const color = f => `var(--${f.toLowerCase()})`;
const short = t => t.replace('Natural Gas Fired', 'NG').replace('Natural Gas', 'NG');
const periodName = p => `${MONTHS[p.slice(5) - 1]} ${p.slice(0, 4)}`;
const ym = (y, m) => y * 12 + m - 1;
const ymName = v => `${MONTHS[v % 12]} ${Math.floor(v / 12)}`;

// ---------- state, kept in the URL so any view can be shared ----------
let index, summaries = {}, unitFiles = {}, picked = null, allRows = false, allGrid = false, allProjects = false;
const hash = new URLSearchParams(location.hash.slice(1));
const oneOf = (v, list) => list.includes(v) ? v : list[0];
const state = {
  period: hash.get('report'),
  compare: hash.has('vs') ? hash.get('vs').split(',').filter(Boolean) : null,
  status: oneOf(hash.get('status'), ['both', 'op', 'pl']),
  measure: oneOf(hash.get('measure'), ['cap', 'gen']),
  grain: oneOf(hash.get('by'), ['month', 'year']),
  span: oneOf(hash.get('years'), ['near', 'all']), // year view only
  shared: hash.get('scale') === 'same',
  tech: hash.get('tech'),
};
const yearsBefore = p => [1, 2].map(n => `${p.slice(0, 4) - n}${p.slice(4)}`).filter(q => index.periods.includes(q));
function saveState() {
  const h = new URLSearchParams();
  // Leave defaults out, so a plain bookmark always opens the newest report.
  if (state.period !== index.periods[0]) h.set('report', state.period);
  if (String(state.compare) !== String(yearsBefore(state.period))) h.set('vs', state.compare);
  if (state.status !== 'both') h.set('status', state.status);
  if (state.measure !== 'cap') h.set('measure', state.measure);
  if (state.grain !== 'month') h.set('by', state.grain);
  if (state.span !== 'near') h.set('years', state.span);
  if (state.shared) h.set('scale', 'same');
  if (state.tech) h.set('tech', state.tech);
  try { // embedded copies of the page may not be allowed to change the address
    history.replaceState(null, '', h.size ? '#' + h : location.pathname + location.search);
  } catch { /* the page works without it */ }
}

// ---------- data ----------
const getJSON = async url => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
};
const loadSummary = p => summaries[p] ??= getJSON(`data/${p}.json`).then(d => summaries[p] = d)
  .catch(e => { delete summaries[p]; throw e; });
// Everything is held in GW, or in TWh per year when showing estimated energy.
const factor = t => state.measure === 'gen' ? (CF[t] ?? 1) * 8.76 / 1000 : 1 / 1000;
const unit = () => state.measure === 'gen' ? 'TWh/yr' : 'GW';
const measured = () => state.measure === 'gen' ? 'Estimated TWh/yr' : 'GW of nameplate capacity';
const sheets = () => ({ both: ['Operating', 'Planned'], op: ['Operating'], pl: ['Planned'] })[state.status];
const fmt = v => {
  const a = Math.abs(v);
  return a === 0 ? '0' : a < 0.01 ? '<0.01' : v.toLocaleString('en-US',
    { maximumFractionDigits: a >= 100 ? 0 : a >= 1 ? 1 : 2 });
};
const signed = v => Math.abs(v) < 0.005 ? '0' : (v > 0 ? '+' : '−') + fmt(Math.abs(v));

function totals(p) {
  const d = summaries[p], out = new Map();
  for (const s of sheets()) for (const [t, , , mw] of d[s]) {
    const name = d.techs[t], r = out.get(name) ?? { Operating: 0, Planned: 0, all: 0 };
    const v = mw * factor(name);
    r[s] += v; r.all += v; out.set(name, r);
  }
  return out;
}
const reportYear = () => +state.period.slice(0, 4);
const nowX = () => state.grain === 'year' ? reportYear() : ym(reportYear(), +state.period.slice(5));
// The last year with anything planned, in any report on screen.
const lastYear = () => Math.max(reportYear() + 1, ...[state.period, ...state.compare]
  .flatMap(p => summaries[p].Planned.map(r => r[1])));
const range = () => state.grain === 'month' ? [ym(reportYear() - 3, 1), ym(reportYear() + 5, 8)]
  : state.span === 'near' ? [reportYear() - NEAR_YEARS, reportYear() + NEAR_YEARS]
  : [START_YEAR, lastYear()];
const xName = x => state.grain === 'year' ? String(x) : ymName(x);

/** Map of technology -> array of values, one per month or year in range(). */
function series(p) {
  const d = summaries[p], [lo, hi] = range(), out = new Map();
  for (const s of sheets()) for (const [t, y, m, mw] of d[s]) {
    if (state.grain === 'month' && !m) continue;
    const x = state.grain === 'year' ? y : ym(y, m);
    if (x < lo || x > hi) continue;
    const name = d.techs[t];
    if (!out.has(name)) out.set(name, new Array(hi - lo + 1).fill(0));
    out.get(name)[x - lo] += mw * factor(name);
  }
  return out;
}
const periodColor = i => `var(--p${i})`;

// ---------- controls ----------
function renderControls() {
  $('period').replaceChildren(...index.periods.map(p => new Option(periodName(p), p)));
  $('period').value = state.period;
  const add = $('add'), left = index.periods.filter(p => p !== state.period && !state.compare.includes(p));
  add.replaceChildren(new Option('+ Add report', ''), ...left.map(p => new Option(periodName(p), p)));
  add.hidden = state.compare.length >= MAX_COMPARE;
  $('compare').replaceChildren(...state.compare.map((p, i) => el('button', {
    type: 'button', textContent: periodName(p), ariaLabel: `Remove ${periodName(p)}`, c: periodColor(i + 1),
    onclick: () => { state.compare = state.compare.filter(q => q !== p); update(); },
  })), add);
  for (const k of ['status', 'measure', 'grain', 'span'])
    document.querySelector(`input[name=${k}][value=${state[k]}]`).checked = true;
  $('shared').checked = state.shared;
  $('span').hidden = state.grain !== 'year';
}

// ---------- scoreboard ----------
function renderBoard() {
  const now = [...totals(state.period)].sort((a, b) => b[1].all - a[1].all);
  const base = [...state.compare].filter(p => p < state.period).sort().pop();
  const then = base && totals(base), max = now[0]?.[1].all || 1;
  const sum = now.reduce((a, [, r]) => a + r.all, 0);
  const label = { both: 'operating and planned', op: 'operating', pl: 'planned' }[state.status];
  const what = state.measure === 'gen' ? 'estimated annual energy' : 'nameplate capacity';
  $('summary').textContent = `The United States has ${fmt(sum)} ${unit()} of ${label} ${what} as of ${periodName(state.period)}`
    + (then ? `, ${signed(sum - [...then.values()].reduce((a, r) => a + r.all, 0))} ${unit()} since ${periodName(base)}.` : '.');
  $('board-title').textContent = `Top technologies by ${what}`;
  $('board-note').textContent = `${unit()}` + (base ? `, with change since ${periodName(base)}` : '')
    + (state.status === 'both' ? '. Solid is operating, faded is planned.' : '.')
    + ' Tap one to see only its projects.'
    + (state.measure === 'gen' ? ' Energy is nameplate capacity times a typical capacity factor. * No factor set, so counted at 100%.' : '');
  $('rows').replaceChildren(...now.slice(0, allRows ? undefined : TOP).map(([t, r]) => {
    const bar = el('span', { className: 'bar', c: color(family(t)) });
    for (const [k, cls] of [['Operating', 'op'], ['Planned', 'pl']])
      if (r[k] > 0) bar.append(el('u', { className: cls, style: `width:${r[k] / max * 100}%` }));
    const row = el('button', { type: 'button', className: 'row', onclick: () => pickTech(state.tech === t ? null : t) },
      el('span', { textContent: short(t) + (state.measure === 'gen' && !(t in CF) ? ' *' : '') }),
      el('b', { textContent: fmt(r.all) }),
      el('i', { textContent: then ? signed(r.all - (then.get(t)?.all ?? 0)) : '' }), bar);
    row.setAttribute('aria-pressed', state.tech === t);
    return row;
  }));
  moreButton('more-rows', now.length, allRows);
}
function moreButton(id, n, open) {
  $(id).hidden = n <= TOP;
  $(id).textContent = open ? `Show the top ${TOP}` : `Show all ${n} technologies`;
}
function pickTech(t) {
  state.tech = t; allProjects = false;
  saveState(); renderBoard(); renderStack();
  if (t && innerWidth < 1000) document.querySelector('.time').scrollIntoView(
    { behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// ---------- charts ----------
function niceTicks(max, n) {
  if (!(max > 0)) return [0, 1];
  const raw = max / n, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(k => k * p).find(s => s >= raw * 0.999);
  const out = [];
  for (let i = 0; i <= Math.ceil(max / step - 1e-9); i++) out.push(+(i * step).toPrecision(6));
  return out;
}
/** Draw gridlines, axes and the built/planned divider; return the scales. */
function frame(s, max, { left, top, nTicks, yearGap, divider }) {
  const W = s.clientWidth, H = s.clientHeight, [lo, hi] = range(), bottom = 22;
  const ticks = niceTicks(max, nTicks), yMax = ticks.at(-1), slot = (W - left) / (hi - lo + 1);
  const y = v => H - bottom - v / yMax * (H - bottom - top);
  const x = v => left + (v - lo) * slot;
  s.replaceChildren();
  s.setAttribute('viewBox', `0 0 ${W} ${H}`);
  for (const t of ticks) {
    s.append(svg('line', { x1: left, x2: W, y1: y(t), y2: y(t), stroke: t ? 'var(--grid)' : 'var(--axis)' }));
    s.append(svg('text', { x: left - 6, y: y(t) + 4, 'text-anchor': 'end' }, t.toLocaleString('en-US')));
  }
  const per = state.grain === 'year' ? 1 : 12, y0 = lo / per, y1 = Math.floor(hi / per);
  let step = 1;
  for (const c of [1, 2, 4, 5, 10, 20, 40]) { step = c; if (c * per * slot >= yearGap) break; }
  for (let yr = Math.ceil(y0 / step) * step; yr <= y1; yr++) {
    if (yr % step) continue;
    const px = x(yr * per) + (per === 1 ? slot / 2 : 0);
    if (px + 16 > W) continue;
    s.append(svg('text', { x: px, y: H - 5, 'text-anchor': px - left < 14 ? 'start' : 'middle' }, yr));
  }
  // The report month (or part-built year) is the last one with anything built.
  const nx = x(nowX() + 1);
  s.append(svg('line', { x1: nx, x2: nx, y1: divider ? 4 : top, y2: H - bottom, stroke: 'var(--ink2)', 'stroke-dasharray': '2 3' }));
  if (divider) {
    // Near the right edge, slide both labels left so "Planned" is not cut off.
    const lx = Math.min(nx, W - 52);
    s.append(svg('text', { x: lx - 6, y: 12, 'text-anchor': 'end' }, 'Built'));
    s.append(svg('text', { x: lx + 6, y: 12 }, 'Planned'));
  }
  return { x, y, slot, lo, hi, left, base: H - bottom };
}
const indexAt = (e, s, f) =>
  Math.max(0, Math.min(f.hi - f.lo, Math.floor((e.clientX - s.getBoundingClientRect().left - f.left) / f.slot)));

let stackFrame, highlight;
function renderStack() {
  const data = series(state.period), [lo, hi] = range(), n = hi - lo + 1;
  const groups = FAMILIES.map(f => ({ f, v: new Array(n).fill(0) }));
  for (const [t, v] of data) {
    if (state.tech && t !== state.tech) continue;
    const g = groups[FAMILIES.indexOf(family(t))];
    v.forEach((q, i) => g.v[i] += q);
  }
  const used = groups.filter(g => g.v.some(v => v > 0));
  const sums = Array.from({ length: n }, (_, i) => used.reduce((a, g) => a + g.v[i], 0));
  const by = state.grain;
  $('time-title').textContent = (state.tech ? short(state.tech) : 'What was built, and what is coming') + `, by ${by}`;
  $('time-note').textContent = `${measured()} by the ${by} it started or is due to start operating. Tap or drag for detail.`;
  $('clear').hidden = !state.tech;
  $('clear').textContent = 'Show all technologies';
  $('legend').replaceChildren(...(used.length > 1 ? used.map(g => el('span', { textContent: g.f, c: color(g.f) })) : []));

  const s = $('stack');
  const f = stackFrame = frame(s, Math.max(...sums), { left: 40, top: 22, nTicks: 4, yearGap: 44, divider: true });
  highlight = svg('rect', { y: 18, height: f.base - 18, fill: 'var(--ink)', opacity: .12 });
  s.append(highlight);
  const w = Math.min(24, Math.max(1, f.slot * (f.slot > 5 ? .8 : .85)));
  sums.forEach((_, i) => {
    let acc = 0;
    for (const g of used) {
      if (!(g.v[i] > 0)) continue;
      const y0 = f.y(acc), y1 = f.y(acc += g.v[i]), h = y0 - y1;
      s.append(svg('rect', { x: f.x(f.lo + i) + (f.slot - w) / 2, y: y1, width: w, height: h > 4 ? h - 1 : h, fill: color(g.f) }));
    }
  });
  s.setAttribute('aria-label', `Stacked bars of ${unit()} by ${by}. Use the arrow keys to step through; values are listed below.`);
  if (picked == null || picked < lo || picked > hi) picked = nowX();
  renderDetail();
}
function pick(x) {
  const [lo, hi] = range(), next = Math.max(lo, Math.min(hi, x));
  if (next === picked) return;
  picked = next; allProjects = false; renderDetail();
}
function renderDetail() {
  const [lo, hi] = range(), f = stackFrame, i = picked - lo;
  highlight.setAttribute('x', f.x(picked)); highlight.setAttribute('width', Math.max(f.slot, 3));
  const rows = [...series(state.period)].filter(([t, v]) => v[i] > 0 && (!state.tech || t === state.tech))
    .sort((a, b) => b[1][i] - a[1][i]);
  $('detail-title').textContent = `${xName(picked)}: ${fmt(rows.reduce((a, [, v]) => a + v[i], 0))} ${unit()}`;
  $('prev').disabled = picked <= lo; $('next').disabled = picked >= hi;
  $('mix').replaceChildren(...rows.map(([t, v]) => el('div', { className: 'mix' },
    el('span', { textContent: short(t), c: color(family(t)) }), el('b', { textContent: fmt(v[i]) }))));
  renderProjects();
}
let projectTimer;
function renderProjects() {
  const p = state.period, box = $('projects'), file = unitFiles[p];
  clearTimeout(projectTimer);
  if (!index.units.includes(p)) {
    box.replaceChildren(el('h4', { textContent: 'Project lists are kept for the 13 most recent reports only.' }));
    return;
  }
  const year = state.grain === 'year' ? picked : Math.floor(picked / 12);
  if (year < reportYear() - 3) {
    box.replaceChildren(el('h4', { textContent: `Project lists start in ${reportYear() - 3}.` }));
    return;
  }
  if (!file?.units) {
    box.replaceChildren(el('h4', { textContent: file === 'error' ? 'Could not load projects.' : 'Loading projects…' }));
    if (!file) {
      unitFiles[p] = 'loading';
      getJSON(`data/${p}.units.json`).then(d => { unitFiles[p] = d; }, () => { unitFiles[p] = 'error'; })
        .then(() => { if (state.period === p) renderProjects(); });
    }
    return;
  }
  // Rebuilding this list on every pixel of a drag would stutter on phones.
  projectTimer = setTimeout(() => {
    const techs = summaries[p].techs;
    // EIA status codes below are the operating ones; everything else is planned.
    const operating = u => /^\((OP|SB|OA|OS)\)/.test(u[4]);
    const list = file.units.filter(u =>
      (state.grain === 'year' ? u[6] === picked : ym(u[6], u[7]) === picked)
      && (!state.tech || techs[u[5]] === state.tech)
      && (state.status === 'both' || operating(u) === (state.status === 'op')));
    const n = allProjects ? 200 : 8;
    box.replaceChildren(
      el('h4', { textContent: list.length ? `${list.length} project${list.length > 1 ? 's' : ''}, largest first` : 'No projects' }),
      ...list.slice(0, n).map(([name, owner, county, st, status, t, , , mw]) => el('div', { className: 'proj' },
        el('span', { textContent: name }), el('b', { textContent: `${mw.toLocaleString('en-US')} MW` }),
        el('small', { textContent: [short(techs[t]), [county, st].filter(Boolean).join(', '), owner, status.replace(/^\(\w+\) /, '')].filter(Boolean).join(' · ') }))));
    if (list.length > 8 && !allProjects) box.append(el('button', {
      type: 'button', className: 'more', textContent: list.length > 200 ? 'Show the largest 200' : `Show all ${list.length}`,
      onclick: () => { allProjects = true; renderProjects(); },
    }));
  }, 60);
}

function renderGrid() {
  const periods = [state.period, ...state.compare], data = periods.map(series);
  const rank = [...totals(state.period)].sort((a, b) => b[1].all - a[1].all).map(([t]) => t);
  const names = rank.slice(0, allGrid ? undefined : TOP);
  const peak = t => Math.max(0, ...data.map(d => Math.max(0, ...(d.get(t) ?? []))));
  const top = Math.max(...names.map(peak));
  $('multi-note').textContent = `${measured()} by ${state.grain}, as reported in each edition. The dotted line is ${periodName(state.period)}.`
    + (state.shared ? '' : ' Scales differ between charts.');
  $('multi-legend').replaceChildren(...periods.map((p, i) => el('span', { textContent: `${periodName(p)} report`, c: periodColor(i) })));
  const cells = names.map(t => {
    const s = svg('svg', { role: 'img', 'aria-label': `${t}, ${unit()} by ${state.grain}` });
    return { t, s, node: el('div', {}, el('h3', { textContent: short(t) }), s) };
  });
  $('grid').replaceChildren(...cells.map(c => c.node));
  for (const { t, s } of cells) {
    const f = frame(s, state.shared ? top : peak(t), { left: 34, top: 6, nTicks: 2, yearGap: 40 });
    const mid = i => f.x(f.lo + i) + f.slot / 2;
    // Oldest first, so the current report is drawn on top.
    for (let k = periods.length - 1; k >= 0; k--) {
      const v = data[k].get(t);
      if (v) s.append(svg('polyline', {
        points: v.map((q, i) => `${mid(i).toFixed(1)},${f.y(q).toFixed(1)}`).join(' '),
        fill: 'none', stroke: periodColor(k), 'stroke-width': k ? 1.5 : 2, 'stroke-linejoin': 'round',
      }));
    }
    const cross = svg('line', { y1: 6, y2: f.base, stroke: 'var(--ink2)', visibility: 'hidden' });
    // An invisible sheet, so touches between the lines still count.
    s.append(cross, svg('rect', { x: 0, y: 0, width: s.clientWidth, height: s.clientHeight, fill: 'transparent' }));
    s.onpointermove = s.onpointerdown = e => {
      const i = indexAt(e, s, f);
      cross.setAttribute('x1', mid(i)); cross.setAttribute('x2', mid(i)); cross.setAttribute('visibility', 'visible');
      showTip(e, `${short(t)}, ${xName(f.lo + i)}`, periods.map((p, k) =>
        [`${fmt(data[k].get(t)?.[i] ?? 0)} ${unit()} in ${periodName(p)} report`, periodColor(k)]));
    };
    s.onpointerleave = s.onpointercancel = () => { cross.setAttribute('visibility', 'hidden'); $('tip').hidden = true; };
  }
  moreButton('more-grid', rank.length, allGrid);
}
function showTip(e, title, lines) {
  const tip = $('tip');
  tip.replaceChildren(el('p', { textContent: title }), ...lines.map(([t, c]) => el('div', { textContent: t, c })));
  tip.hidden = false;
  const { width, height } = tip.getBoundingClientRect(), above = e.clientY - height - 20;
  tip.style.left = Math.max(8, Math.min(innerWidth - width - 8, e.clientX - width / 2)) + 'px';
  tip.style.top = (above > 8 ? above : e.clientY + 24) + 'px';
}

// ---------- wiring ----------
let turn = 0;
async function update() {
  const mine = ++turn;
  renderControls(); saveState();
  $('main').classList.add('busy');
  try {
    await Promise.all([state.period, ...state.compare].map(loadSummary));
  } catch (e) {
    if (mine === turn) $('summary').textContent = 'Could not load that report. Check your connection and try again.';
    return;
  }
  if (mine !== turn) return; // a newer choice was made while loading
  if (state.tech && !summaries[state.period].techs.includes(state.tech)) state.tech = null;
  $('main').hidden = false;
  $('main').classList.remove('busy');
  renderBoard(); renderStack(); renderGrid();
}
$('period').onchange = e => {
  // Keep "one and two years earlier" following the report until it is customised.
  const auto = String(state.compare) === String(yearsBefore(state.period));
  state.period = e.target.value;
  state.compare = auto ? yearsBefore(state.period) : state.compare.filter(p => p !== state.period);
  picked = null; update();
};
$('add').onchange = e => { state.compare = [...state.compare, e.target.value].sort().reverse(); update(); };
for (const k of ['status', 'measure', 'grain', 'span'])
  $(k).onchange = e => { state[k] = e.target.value; if (k === 'grain' || k === 'span') picked = null; allProjects = false; update(); };
$('shared').onchange = e => { state.shared = e.target.checked; saveState(); renderGrid(); };
$('more-rows').onclick = () => { allRows = !allRows; renderBoard(); };
$('more-grid').onclick = () => { allGrid = !allGrid; renderGrid(); };
$('clear').onclick = () => pickTech(null);
$('prev').onclick = () => pick(picked - 1);
$('next').onclick = () => pick(picked + 1);
const stack = $('stack');
stack.onpointerdown = e => pick(stackFrame.lo + indexAt(e, stack, stackFrame));
stack.onpointermove = e => { if (e.buttons) pick(stackFrame.lo + indexAt(e, stack, stackFrame)); };
stack.onkeydown = e => {
  const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (d) { e.preventDefault(); pick(picked + d); }
};
let width = innerWidth;
addEventListener('resize', () => { // phones fire resize when the address bar hides
  if (innerWidth === width || $('main').hidden) return;
  width = innerWidth; renderStack(); renderGrid();
});

getJSON('data/index.json').then(d => {
  index = d;
  if (!index.periods.includes(state.period)) state.period = index.periods[0];
  state.compare = (state.compare ?? yearsBefore(state.period))
    .filter(p => index.periods.includes(p) && p !== state.period).slice(0, MAX_COMPARE);
  return update();
}).catch(() => { $('summary').textContent = 'Could not load the data. Check your connection and reload.'; });
}
