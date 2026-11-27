// New-pool wizard + reusable schedule picker (NFL & college via the free live feed).
import { $, api, html, money, on, toast, teamBadge, fmtDate, esc } from '../core.js';
import { T, ROOT, ctx, navigate, setView, view, payoutPreview } from './shared.js';

const thanksgiving = (y) => { const d = new Date(Date.UTC(y, 10, 1)); const first = (4 - d.getUTCDay() + 7) % 7; return `${y}11${String(1 + first + 21).padStart(2, '0')}`; };

function quickPicks() {
  const now = new Date();
  const y = now.getUTCMonth() >= 2 ? now.getUTCFullYear() : now.getUTCFullYear() - 1; // NFL season year
  return [
    { label: 'This week', league: 'nfl', q: {} },
    { label: '🦃 Thanksgiving', league: 'nfl', q: { dates: thanksgiving(y) } },
    { label: '🎄 Christmas', league: 'nfl', q: { dates: `${y}1225` } },
    { label: 'Wild Card', league: 'nfl', q: { seasontype: 3, week: 1 } },
    { label: 'Divisional', league: 'nfl', q: { seasontype: 3, week: 2 } },
    { label: 'Conference', league: 'nfl', q: { seasontype: 3, week: 3 } },
    { label: '🏆 Super Bowl', league: 'nfl', q: { seasontype: 3, week: 5 } },
    { label: 'College this week', league: 'ncaaf', q: {} },
    { label: 'Bowls & CFP', league: 'ncaaf', q: { seasontype: 3, week: 1 } },
  ];
}

/**
 * Renders a schedule picker into `el`. multi=false → one game. onChange(selectedEvents[]).
 */
export function schedulePicker(el, { multi = false, initial = [], onChange, onTbd = null }) {
  const st = { league: initial[0]?.league || 'nfl', q: {}, data: null, selected: new Map(initial.map((e) => [e.eventId, e])), loading: false, err: null, quick: initial[0]?.league === 'ncaaf' ? 7 : 0 };
  const load = async () => {
    const seq = (st.seq = (st.seq || 0) + 1);
    st.loading = true; st.err = null; draw();
    const params = new URLSearchParams({ league: st.league, ...Object.fromEntries(Object.entries(st.q).map(([k, v]) => [k, String(v)])) });
    let data = null;
    let err = null;
    try { data = await api(`/admin/schedule?${params}`); } catch (ex) { err = ex.message; }
    if (seq !== st.seq) return; // a newer request superseded this one
    st.data = data; st.err = err;
    st.loading = false; draw();
  };
  const weekOptions = () => {
    const cal = st.data?.calendar || [];
    return cal.filter((c) => c.entries?.length).map((c) => html`<optgroup label="${c.label}">${c.entries.map((e) => html`<option value="${c.value}|${e.value}" ${String(st.q.seasontype) === String(c.value) && String(st.q.week) === String(e.value) ? 'selected' : ''}>${e.label} · ${e.detail || ''}</option>`)}</optgroup>`);
  };
  // The Super Bowl appears on the feed only once both teams are known; offer a TBD game that auto-links later.
  const superBowlPreset = () => {
    const post = (st.data?.calendar || []).find((c) => String(c.value) === '3');
    const entry = post?.entries.find((e) => /super bowl/i.test(e.label));
    let start = null;
    if (entry?.endDate) {
      const d = new Date(entry.endDate);
      d.setUTCDate(d.getUTCDate() - d.getUTCDay());
      d.setUTCHours(23, 30, 0, 0);
      if (d > new Date(entry.endDate)) d.setUTCDate(d.getUTCDate() - 7);
      start = d.toISOString();
    }
    return { name: 'Super Bowl', away: 'NFC Champion', home: 'AFC Champion', startIso: start, autolink: { league: 'nfl', seasontype: 3, week: Number(entry?.value || 5) } };
  };
  const isSuperBowlQuery = () => st.league === 'nfl' && String(st.q.seasontype) === '3' && String(st.q.week) === '5';
  const draw = () => {
    const evs = st.data?.events || [];
    el.innerHTML = String(html`
      <div class="sched-bar">
        <div class="seg" role="group" aria-label="League">
          <button type="button" data-league="nfl" aria-pressed="${st.league === 'nfl'}">NFL</button>
          <button type="button" data-league="ncaaf" aria-pressed="${st.league === 'ncaaf'}">College</button></div>
        ${st.data?.calendar?.length ? html`<select class="input" data-week style="flex:1 1 220px;min-height:40px"><option value="">Jump to week…</option>${weekOptions()}</select>` : ''}
      </div>
      <div class="chips-scroll" role="group" aria-label="Quick picks">${quickPicks().map((p, i) => html`<button type="button" data-quick="${i}" aria-pressed="${st.quick === i}">${p.label}</button>`)}</div>
      ${st.loading ? html`<div class="page-loading" style="min-height:160px"><div class="spinner"></div></div>`
        : st.err ? html`<p class="notice warn">${st.err}</p>`
          : !evs.length ? (isSuperBowlQuery() && onTbd
            ? html`<div class="notice info"><b>The Super Bowl matchup isn't set yet.</b> Set it up now with the teams as "NFC Champion" and "AFC Champion" — families can start buying squares today. We'll automatically link the real game and turn on live scoring as soon as the matchup is announced.
                <div style="margin-top:.6rem"><button type="button" class="btn btn-primary" data-tbd="superbowl">🏆 Set up the Super Bowl (teams TBD)</button></div></div>`
            : html`<p class="notice">No games found for this selection yet.${onTbd ? html` <button type="button" class="link-btn" data-tbd="custom">Use a custom / TBD game instead</button>` : ' For games without a schedule, use a custom / TBD game.'}</p>`)
            : html`${multi ? html`<div class="row between" style="margin:.4rem 0"><span class="small muted">${st.selected.size} selected</span><button type="button" class="btn btn-xs" data-all>Select all ${evs.length}</button></div>` : ''}
              <div class="sched-list">${evs.map((e) => html`<button type="button" class="sched-game" data-ev="${e.eventId}" aria-pressed="${st.selected.has(e.eventId)}">
                <div><div class="tm">${teamBadge(e.away)}${e.away.rank ? `#${e.away.rank} ` : ''}${e.away.name}${e.state !== 'pre' ? html` <b>${e.awayScore}</b>` : ''}</div>
                  <div class="tm">${teamBadge(e.home)}${e.home.rank ? `#${e.home.rank} ` : ''}${e.home.name}${e.state !== 'pre' ? html` <b>${e.homeScore}</b>` : ''}</div></div>
                <span class="pick-ind">✓</span>
                <span class="when">${e.notes ? `${e.notes} · ` : ''}${e.state === 'pre' ? fmtDate(e.startTime) : e.detail}${e.broadcast ? ` · ${e.broadcast}` : ''}</span>
              </button>`)}</div>`}`);
  };
  const emit = () => onChange([...st.selected.values()]);
  on(el, 'click', '[data-league]', (_e, b) => { st.league = b.dataset.league; st.q = {}; st.quick = st.league === 'nfl' ? 0 : 7; load(); });
  on(el, 'click', '[data-quick]', (_e, b) => { const p = quickPicks()[Number(b.dataset.quick)]; st.quick = Number(b.dataset.quick); st.league = p.league; st.q = p.q; load(); });
  on(el, 'change', '[data-week]', (_e, s) => { if (!s.value) return; const [seasontype, week] = s.value.split('|'); st.q = { seasontype, week, ...(st.data?.season?.year ? { year: st.data.season.year } : {}) }; st.quick = -1; load(); });
  on(el, 'click', '[data-ev]', (_e, b) => {
    const ev = st.data.events.find((x) => x.eventId === b.dataset.ev);
    if (!multi) st.selected.clear();
    if (st.selected.has(ev.eventId)) st.selected.delete(ev.eventId); else st.selected.set(ev.eventId, ev);
    draw(); emit();
  });
  on(el, 'click', '[data-all]', () => { for (const e of st.data.events) st.selected.set(e.eventId, e); draw(); emit(); });
  on(el, 'click', '[data-tbd]', (_e, b) => onTbd?.(b.dataset.tbd === 'superbowl' ? superBowlPreset() : null));
  load();
  return { get selected() { return [...st.selected.values()]; } };
}

const PRESETS = [
  { name: 'Classic', desc: '25% each quarter', p: { q1: 25, q2: 25, q3: 25, final: 25 } },
  { name: 'Final heavy', desc: '20 / 20 / 20 / 40', p: { q1: 20, q2: 20, q3: 20, final: 40 } },
  { name: 'Half & Final', desc: '50 / 50', p: { q1: 0, q2: 50, q3: 0, final: 50 } },
  { name: 'Final only', desc: 'Winner takes all', p: { q1: 0, q2: 0, q3: 0, final: 100 } },
];

export function wizard() {
  const s = {
    step: 0,
    type: 'squares10',
    demo: false,
    games: [],
    custom: null,
    useCustom: false,
    d: { title: '', slug: '', subtitle: ctx.info.tenant.tagline ? `${ctx.info.tenant.tagline} Fundraiser` : '', price: '', max: 10, top_label: '', left_label: '', top_side: 'away', pool_percent: 50, periods: PRESETS[0].p, unsold: 'rollover', places: [60, 30, 10], tiebreaker: true },
    pay: { methods: ['venmo', 'cash'], venmo_handle: '', venmo_last4: '', cash_instructions: '', other_label: '', other_instructions: '', phone: true, player: true, player_label: "Player's last name", email: 'optional' },
  };
  const isSquares = () => s.type.startsWith('squares');
  const steps = ['Type', 'Game', 'Details', 'Payments', 'Review'];

  const slateName = () => {
    const d = new Date(s.games[0]?.startTime || Date.now());
    const day = new Date(d.toLocaleString('en-US', { timeZone: 'America/New_York' }));
    if (day.getMonth() === 10 && day.getDay() === 4 && day.getDate() >= 22) return 'THANKSGIVING';
    if (day.getMonth() === 11 && day.getDate() === 25) return 'CHRISTMAS';
    return (s.games[0]?.notes || '').split(' - ')[0].toUpperCase() || d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase();
  };

  const autoTitles = () => {
    const g = s.useCustom ? null : s.games[0];
    const multiSq = isSquares() && !s.useCustom && s.games.length > 1;
    if (!s.d.title) {
      if (s.useCustom && s.custom?.name) s.d.title = `${s.custom.name} ${isSquares() ? 'Squares' : "Pick'em"}`.toUpperCase();
      else if (multiSq) s.d.title = `${slateName()} SQUARES`.slice(0, 60);
      else if (g && isSquares()) s.d.title = (/super bowl/i.test(g.notes || g.name) ? 'SUPER BOWL POOL' : `${g.away.abbr} vs ${g.home.abbr} SQUARES`).toUpperCase();
      else if (s.games.length) s.d.title = `${slateName()} PICK'EM`.slice(0, 60);
    }
    if (isSquares()) {
      const top = multiSq ? 'Away team' : s.useCustom ? s.custom?.away : g?.away?.name;
      const left = multiSq ? 'Home team' : s.useCustom ? s.custom?.home : g?.home?.name;
      if (!s.d.top_label && top) s.d.top_label = top.toUpperCase().slice(0, 32);
      if (!s.d.left_label && left) s.d.left_label = left.toUpperCase().slice(0, 32);
    }
  };

  const draw = () => {
    setView(html`<a class="back-link" href="${ROOT}" data-link>← Pools</a>
      <div class="page-head"><h1>New pool</h1></div>
      <div class="wizard-steps">${steps.map((l, i) => html`<span class="${i <= s.step ? 'on' : ''}">${i + 1}. ${l}</span>`)}</div>
      <form id="wz" class="card" novalidate>${[stepType, stepGame, stepDetails, stepPay, stepReview][s.step]()}
        <p class="error-text" data-error role="alert"></p>
        <div class="row between" style="margin-top:1rem">${s.step ? html`<button type="button" class="btn" data-back>← Back</button>` : html`<span></span>`}
          <button type="submit" class="btn btn-primary btn-lg">${s.step === 4 ? (s.demo ? 'Create demo pool' : 'Create pool') : 'Next →'}</button></div>
      </form>`);
    if (s.step === 1) mountGame();
    wizardPreview();
  };

  const wizardPreview = () => {
    const f = $('#wz');
    const box = f?.querySelector('#po-preview');
    if (!box) return;
    const cells = s.type === 'squares5' ? 25 : 100;
    box.innerHTML = String(payoutPreview({
      priceCents: Math.round(Number(f.price.value || 0) * 100), cells, sold: cells, mode: 'percent', poolPct: Number(f.pool_percent.value), basis: 'full', games: s.useCustom ? 1 : Math.max(1, s.games.length),
      periods: Object.fromEntries(['q1', 'q2', 'q3', 'final'].map((k) => [k, Number(f.elements[`p_${k}`].value || 0)])),
    }));
  };

  const stepType = () => html`<h3 class="card-title">What kind of pool?</h3>
    <div class="type-cards">${[
      ['squares10', '🔟', 'Squares 10×10', '100 boxes, quarter payouts. The classic.'],
      ['squares5', '5️⃣', 'Quick Squares 5×5', '25 bigger boxes, two numbers each.'],
      ['pickem', '✅', "Pick'em", 'Pick the winner of each game in a slate.'],
      ['confidence', '🎯', "Confidence Pick'em", 'Rank picks by confidence for more points.'],
    ].map(([k, ill, name, desc]) => html`<button type="button" class="type-card" data-type="${k}" aria-pressed="${s.type === k}"><span class="ill">${ill}</span><b>${name}</b><small>${desc}</small></button>`)}</div>
    <label class="check" style="margin-top:1.25rem"><input type="checkbox" name="demo" ${s.demo ? 'checked' : ''}>
      <span><b>Demo mode</b> — create a practice pool with a simulated game. Fill it with fake fans and run a whole game in a minute to see exactly how it works.</span></label>`;

  const stepGame = () => html`<h3 class="card-title">${isSquares() ? 'Pick the game(s)' : 'Pick the games'}</h3>
    ${isSquares() ? html`<p class="small muted" style="margin-top:-.4rem">Pick one game, or several to use <b>one board for all of them</b> (e.g. all three Thanksgiving games) — squares are bought once and stay in the same spot for every game (you choose whether the numbers change per game), and the prize pool is split evenly across the games.</p>` : ''}
    <div class="seg" style="margin-bottom:.9rem"><button type="button" data-mode="sched" aria-pressed="${!s.useCustom}">From schedule</button><button type="button" data-mode="custom" aria-pressed="${s.useCustom}">Custom / TBD game</button></div>
    <div id="sched" class="${s.useCustom ? 'hidden' : ''}"></div>
    <div id="custom" class="${s.useCustom ? '' : 'hidden'}">
      ${s.custom?.autolink ? html`<p class="notice ok small">✅ This game will <b>link to the live feed automatically</b> once the matchup is announced — scores and winners will then update on their own.</p>`
        : html`<p class="small muted">Great for a game that isn't scheduled yet, or any game you'll score by hand. You can link it to the live game later from the pool's Game tab.</p>`}
      <div class="grid-2">
        <label class="field"><span>Game name</span><input name="c_name" value="${s.custom?.name || ''}" placeholder="Super Bowl LXI"></label>
        <label class="field"><span>Kickoff</span><input name="c_start" type="datetime-local" value="${s.custom?.start || ''}"></label>
        <label class="field"><span>${isSquares() ? 'Top-axis team (away)' : 'Away team'}</span><input name="c_away" value="${s.custom?.away || ''}" placeholder="NFC Champion"></label>
        <label class="field"><span>${isSquares() ? 'Side-axis team (home)' : 'Home team'}</span><input name="c_home" value="${s.custom?.home || ''}" placeholder="AFC Champion"></label>
      </div></div>`;

  const mountGame = () => {
    schedulePicker($('#sched'), {
      multi: true, initial: s.games, onChange: (evs) => { s.games = evs; },
      onTbd: (preset) => {
        const local = (iso) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
        s.useCustom = true;
        s.custom = preset ? { name: preset.name, start: local(preset.startIso), away: preset.away, home: preset.home, autolink: preset.autolink } : { name: '', start: '', away: '', home: '' };
        if (preset && isSquares()) Object.assign(s.d, { title: s.d.title || 'SUPER BOWL POOL', top_label: 'NFC CHAMPIONS', left_label: 'AFC CHAMPIONS', top_side: 'away' });
        draw();
      },
    });
  };

  const toLocal = (iso) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
  const suggestedDeadline = () => {
    const starts = s.useCustom ? [s.custom?.start ? new Date(s.custom.start).toISOString() : null] : s.games.map((g) => g.startTime);
    const first = starts.filter(Boolean).sort()[0];
    return first ? toLocal(new Date(new Date(first).getTime() - 3600e3).toISOString()) : '';
  };

  const stepDetails = () => {
    autoTitles();
    const d = s.d;
    if (!d.deadline) d.deadline = suggestedDeadline();
    return html`<h3 class="card-title">Details & payouts</h3>
      <div class="grid-2">
        <label class="field"><span>Pool name</span><input name="title" value="${d.title}" required maxlength="80"></label>
        <label class="field"><span>Pool URL</span><div class="input-prefix"><b>/</b><input name="slug" value="${d.slug}" maxlength="40" pattern="[a-z0-9-]{2,40}" placeholder="auto"></div><span class="hint">e.g. thanksgiving2026 → ${ctx.info.tenant.publicUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}/thanksgiving2026</span></label>
      </div>
      <label class="field"><span>Subtitle</span><input name="subtitle" value="${d.subtitle}" maxlength="120" placeholder="Travel Baseball Fundraiser"></label>
      <div class="grid-3">
        <label class="field"><span>Price per ${isSquares() ? 'square' : 'entry'}</span><div class="input-prefix"><b>$</b><input name="price" type="number" inputmode="decimal" min="0" step="0.01" value="${d.price}" required placeholder="10"></div></label>
        ${isSquares() ? html`<label class="field"><span>Max squares per checkout</span><input name="max" type="number" min="1" max="100" value="${d.max}"></label>` : ''}
        ${s.demo ? '' : html`<label class="field"><span>Entry deadline</span><input name="deadline" type="datetime-local" value="${d.deadline}" required><span class="hint">Entries stop${isSquares() ? ' and the numbers are drawn' : ''} at this time. Default: 1 hour before kickoff.</span></label>`}
        <label class="field"><span>Prize pool (% of money in)</span><select name="pool_percent">${[100, 90, 80, 75, 70, 60, 50, 40, 25].map((p) => html`<option value="${p}" ${Number(d.pool_percent) === p ? 'selected' : ''}>${p}% to winners · ${100 - p}% to team</option>`)}</select></label>
      </div>
      ${isSquares() ? html`
        <div class="grid-3">
          <label class="field"><span>Top axis label</span><input name="top_label" value="${d.top_label}" maxlength="32" required></label>
          <label class="field"><span>Side axis label</span><input name="left_label" value="${d.left_label}" maxlength="32" required></label>
          <label class="field"><span>Top axis is the…</span><select name="top_side"><option value="away" ${d.top_side === 'away' ? 'selected' : ''}>Away team</option><option value="home" ${d.top_side === 'home' ? 'selected' : ''}>Home team</option></select></label>
        </div>
        ${!s.useCustom && s.games.length > 1 ? html`<label class="field"><span>Numbers across the ${s.games.length} games</span><select name="digits_mode">
          <option value="same" ${d.digits_mode !== 'per_game' ? 'selected' : ''}>Same numbers for every game</option>
          <option value="per_game" ${d.digits_mode === 'per_game' ? 'selected' : ''}>New numbers for each game (squares stay put)</option></select>
          <span class="hint">New numbers each game gives every square a fresh shot in each game.</span></label>` : ''}
        <div class="field"><span class="label">Quarter payouts</span>
          <div class="radio-cards">${PRESETS.map((p, i) => html`<label class="radio-card"><input type="radio" name="preset" value="${i}" ${JSON.stringify(p.p) === JSON.stringify(d.periods) ? 'checked' : ''}>${p.name}<small>${p.desc}</small></label>`)}</div></div>
        <div class="grid-2">${['q1', 'q2', 'q3', 'final'].map((k) => html`<label class="field"><span>${{ q1: '1st quarter', q2: 'Halftime', q3: '3rd quarter', final: 'Final' }[k]} %</span><input name="p_${k}" type="number" min="0" max="100" value="${d.periods[k]}"></label>`)}</div>
        <label class="field"><span>If a winning square is unsold…</span><select name="unsold"><option value="rollover" ${d.unsold === 'rollover' ? 'selected' : ''}>Roll the prize to the next quarter</option><option value="house" ${d.unsold === 'house' ? 'selected' : ''}>Prize goes to the team</option></select></label>
        <div id="po-preview"></div>`
      : html`<div class="grid-3">${[0, 1, 2].map((i) => html`<label class="field"><span>${['1st', '2nd', '3rd'][i]} place %</span><input name="place${i}" type="number" min="0" max="100" value="${d.places[i] ?? 0}"></label>`)}</div>
        <label class="check"><input type="checkbox" name="tiebreaker" ${d.tiebreaker ? 'checked' : ''}> Tiebreaker: guess total points in the last game</label>`}`;
  };

  const stepPay = () => {
    const p = s.pay;
    return html`<h3 class="card-title">How will people pay?</h3>
      <div class="radio-cards" style="margin-bottom:1rem">${[['venmo', 'Venmo'], ['cash', 'Cash'], ['other', 'Other (Zelle, PayPal…)']].map(([k, l]) => html`<label class="radio-card"><input type="checkbox" name="m_${k}" ${p.methods.includes(k) ? 'checked' : ''}>${l}</label>`)}</div>
      <label class="field"><span>Venmo handle</span><div class="input-prefix"><b>@</b><input name="venmo_handle" value="${p.venmo_handle}" maxlength="40" placeholder="Redbirds-8U"></div><span class="hint">A Venmo QR code is generated from your handle automatically.</span></label>
      <label class="field"><span>Last 4 of the Venmo phone number</span><input name="venmo_last4" value="${p.venmo_last4 || ''}" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" placeholder="1234" style="max-width:8rem"><span class="hint">Venmo sometimes asks payers to confirm this.</span></label>
      <label class="field"><span>Cash instructions</span><textarea name="cash_instructions" maxlength="1000" placeholder="Hand cash to Coach Mike at practice (Tues/Thurs).">${p.cash_instructions}</textarea></label>
      <div class="grid-2"><label class="field"><span>Other method name</span><input name="other_label" value="${p.other_label}" maxlength="40" placeholder="Zelle"></label>
        <label class="field"><span>Other instructions</span><input name="other_instructions" value="${p.other_instructions}" maxlength="1000" placeholder="Send to treasurer@team.org"></label></div>
      <h3 class="card-title" style="margin-top:1rem">What do you need from people?</h3>
      <label class="check"><input type="checkbox" name="c_phone" ${p.phone ? 'checked' : ''}> Phone number (required)</label>
      <label class="check" style="margin-top:.5rem"><input type="checkbox" name="c_player" ${p.player ? 'checked' : ''}> Ask which player they support</label>
      <label class="field" style="margin-top:.5rem"><span>Player field label</span><input name="player_label" value="${p.player_label}" maxlength="40"></label>
      <label class="field"><span>Email</span><select name="c_email"><option value="optional" ${p.email === 'optional' ? 'selected' : ''}>Optional (for receipts)</option><option value="required" ${p.email === 'required' ? 'selected' : ''}>Required</option><option value="off" ${p.email === 'off' ? 'selected' : ''}>Don't ask</option></select></label>`;
  };

  const stepReview = () => {
    const d = s.d;
    const games = s.useCustom ? [{ name: s.custom.name, away: { name: s.custom.away }, home: { name: s.custom.home }, startTime: s.custom.start }] : s.games;
    return html`<h3 class="card-title">Review</h3>
      <dl class="kv">
        <dt>Type</dt><dd>${{ squares10: 'Squares 10×10', squares5: 'Quick Squares 5×5', pickem: "Pick'em", confidence: "Confidence Pick'em" }[s.type]}${s.demo ? ' · DEMO (simulated)' : ''}</dd>
        <dt>Name</dt><dd>${d.title}</dd>
        <dt>Game${games.length > 1 ? 's' : ''}</dt><dd>${games.map((g) => html`<div>${g.away.name} @ ${g.home.name} <span class="muted small">${g.startTime ? fmtDate(g.startTime) : 'TBD'}</span></div>`)}</dd>
        <dt>Price</dt><dd>${money(Math.round(Number(d.price) * 100))}</dd>
        <dt>Prize pool</dt><dd>${d.pool_percent}% to winners</dd>
        <dt>Payments</dt><dd>${s.pay.methods.join(', ')}</dd>
      </dl>
      <p class="notice info small" style="margin-top:1rem">${s.demo ? 'Demo pools open immediately with a simulated game — perfect for testing.' : html`Your pool is created as a <b>draft</b> so you can preview it. Open it when you're ready to share.`}</p>`;
  };

  const collect = (f) => {
    const d = s.d;
    const val = (n) => f.elements[n]?.value;
    if (s.step === 0) s.demo = f.demo.checked;
    if (s.step === 1) {
      s.custom = { name: val('c_name') || '', start: val('c_start') || '', away: val('c_away') || '', home: val('c_home') || '', autolink: s.custom?.autolink };
    }
    if (s.step === 2) {
      Object.assign(d, { title: val('title'), slug: val('slug'), subtitle: val('subtitle'), price: val('price'), pool_percent: Number(val('pool_percent')), deadline: val('deadline') ?? d.deadline });
      if (isSquares()) {
        Object.assign(d, { max: Number(val('max')), top_label: val('top_label'), left_label: val('left_label'), top_side: val('top_side'), unsold: val('unsold'), digits_mode: val('digits_mode') || d.digits_mode || 'same' });
        d.periods = { q1: Number(val('p_q1')), q2: Number(val('p_q2')), q3: Number(val('p_q3')), final: Number(val('p_final')) };
      } else {
        d.places = [0, 1, 2].map((i) => Number(val(`place${i}`)) || 0);
        while (d.places.length > 1 && d.places.at(-1) === 0) d.places.pop();
        d.tiebreaker = f.tiebreaker.checked;
      }
    }
    if (s.step === 3) {
      const p = s.pay;
      p.methods = ['venmo', 'cash', 'other'].filter((k) => f.elements[`m_${k}`].checked);
      Object.assign(p, { venmo_handle: val('venmo_handle').replace(/^@/, ''), venmo_last4: (val('venmo_last4') || '').trim(), cash_instructions: val('cash_instructions'), other_label: val('other_label'), other_instructions: val('other_instructions'), phone: f.c_phone.checked, player: f.c_player.checked, player_label: val('player_label'), email: val('c_email') });
    }
  };

  const validate = () => {
    if (s.step === 1) {
      if (s.useCustom) {
        if (!s.custom.away || !s.custom.home) throw new Error('Enter both team names (placeholders like "AFC Champion" are fine)');
      } else if (!s.games.length) throw new Error(isSquares() ? 'Pick a game, or use Custom / TBD' : 'Pick at least one game');
      if (isSquares() && !s.useCustom && s.games.length > 8) throw new Error('A squares board can cover up to 8 games');
    }
    if (s.step === 2) {
      if (!s.d.title) throw new Error('Give your pool a name');
      if (s.d.price === '' || Number(s.d.price) < 0) throw new Error('Enter a price (0 for free)');
      if (!s.demo && !s.d.deadline) throw new Error('Set an entry deadline — entries stop and numbers are drawn then');
      if (!s.demo && new Date(s.d.deadline) <= new Date()) throw new Error('The entry deadline must be in the future');
      if (isSquares()) {
        const sum = Object.values(s.d.periods).reduce((a, b) => a + b, 0);
        if (sum !== 100) throw new Error(`Quarter payouts must add up to 100% (now ${sum}%)`);
      } else {
        const sum = s.d.places.reduce((a, b) => a + b, 0);
        if (sum !== 100) throw new Error(`Place payouts must add up to 100% (now ${sum}%)`);
      }
    }
    if (s.step === 3) {
      if (!s.pay.methods.length) throw new Error('Choose at least one payment method');
      if (s.pay.methods.includes('venmo') && !s.pay.venmo_handle && !s.demo) throw new Error('Add your Venmo handle (or uncheck Venmo)');
      if (s.pay.venmo_last4 && !/^\d{4}$/.test(s.pay.venmo_last4)) throw new Error('Venmo phone digits must be exactly 4 numbers');
    }
  };

  const create = async () => {
    const d = s.d;
    const type = isSquares() ? 'squares' : 'pickem';
    const settings = {
      subtitle: d.subtitle, price_cents: Math.round(Number(d.price) * 100),
      deadline: !s.demo && d.deadline ? new Date(d.deadline).toISOString() : null,
      payment: { methods: s.pay.methods, venmo_handle: s.pay.venmo_handle, venmo_last4: s.pay.venmo_last4, cash_instructions: s.pay.cash_instructions, other_label: s.pay.other_label, other_instructions: s.pay.other_instructions },
      collect: { phone: s.pay.phone, player: s.pay.player, player_label: s.pay.player_label, email: s.pay.email },
    };
    if (type === 'squares') Object.assign(settings, { grid: s.type === 'squares5' ? 5 : 10, max_per_order: d.max, top_label: d.top_label, left_label: d.left_label, top_side: d.top_side, digits_mode: d.digits_mode === 'per_game' && s.games.length > 1 ? 'per_game' : 'same', payouts: { mode: 'percent', basis: 'full', pool_percent: d.pool_percent, periods: d.periods, unsold: d.unsold } });
    else Object.assign(settings, { scoring: s.type === 'confidence' ? 'confidence' : 'straight', tiebreaker: d.tiebreaker, payouts: { mode: 'percent', basis: 'sold', pool_percent: d.pool_percent, places: d.places } });
    const games = s.useCustom
      ? [{ provider: 'manual', name: s.custom.name, startTime: s.custom.start ? new Date(s.custom.start).toISOString() : null, home: { name: s.custom.home }, away: { name: s.custom.away }, autolink: s.custom.autolink || undefined }]
      : s.games.map((g) => ({ provider: 'espn', league: g.league, eventId: g.eventId, name: g.notes || '' }));
    const r = await api(`/admin/t/${T}/contests`, { method: 'POST', body: { type, title: d.title, slug: d.slug || undefined, settings, games, isDemo: s.demo } });
    toast(s.demo ? 'Demo pool created — try the simulator!' : 'Pool created as a draft', 'ok');
    navigate(`/contests/${r.contest.id}${s.demo ? '?tab=demo' : ''}`);
  };

  draw();
  const root = view();
  root.onclick = (e) => {
    const t = e.target.closest('[data-type]');
    if (t) { s.type = t.dataset.type; s.games = []; for (const b of root.querySelectorAll('[data-type]')) b.setAttribute('aria-pressed', String(b === t)); }
    const m = e.target.closest('[data-mode]');
    if (m) { collect($('#wz')); s.useCustom = m.dataset.mode === 'custom'; draw(); }
    if (e.target.closest('[data-back]')) { collect($('#wz')); s.step--; draw(); }
  };
  root.onchange = (e) => {
    if (e.target.name === 'preset') {
      const p = PRESETS[Number(e.target.value)].p;
      for (const k of Object.keys(p)) $('#wz').elements[`p_${k}`].value = p[k];
    }
    wizardPreview();
  };
  root.oninput = wizardPreview;
  root.onsubmit = async (e) => {
    e.preventDefault();
    const f = $('#wz');
    const err = f.querySelector('[data-error]');
    err.textContent = '';
    try {
      collect(f);
      validate();
      if (s.step === 4) {
        f.querySelector('[type=submit]').classList.add('is-busy');
        await create();
        return;
      }
      s.step++;
      draw();
    } catch (ex) {
      err.textContent = ex.message;
      f.querySelector('[type=submit]')?.classList.remove('is-busy');
    }
  };
}

export { esc };
