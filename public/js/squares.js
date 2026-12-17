// Squares board view: tap-to-select, sticky checkout, live winners.
import { $, api, boot, html, money, on, safeUrl, sheet, store, toast, uid, fmtDate, axisLabels } from './core.js';
import { participantFields, readParticipant, receiptHtml, wireParticipantForm } from './checkout.js';

const VERIFY_LABEL = { verified: '✓ Verified', manual: '✓ Confirmed', pending: '⏳ Verifying', mismatch: '⚠ Under review' };
const VERIFY_TIP = {
  verified: 'Score double-checked against a second official data source',
  manual: 'Score confirmed by the contest organizer',
  pending: 'Double-checking this score against a second data source',
  mismatch: 'Data sources disagree — the organizer is reviewing before this is final',
};
const STATE_CLASS = { a: 'available', u: 'reserved-unpaid', p: 'reserved-paid', t: 'reserved-taken' };

const initials = (name) => {
  const p = String(name || '').replace(/\./g, '').trim().split(/\s+/).filter(Boolean);
  if (!p.length) return '';
  return (p.length > 1 ? p[0][0] + p[p.length - 1][0] : p[0].slice(0, 2)).toUpperCase();
};

function timeLeft(iso) {
  const ms = new Date(iso) - Date.now();
  if (ms <= 0) return 'Closed';
  const m = Math.floor(ms / 60e3);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d ? `${d}d ${h}h left` : h ? `${h}h ${m % 60}m left` : `${m || 1}m left`;
}

export class SquaresView {
  constructor(ctx) {
    this.ctx = ctx;
    this.key = `tph_sel_${boot.tenant.slug}_${boot.contestSlug}`;
    this.watchKey = `tph_watch_${boot.tenant.slug}_${boot.contestSlug}`;
    this.selected = new Set(store.get(this.key, []));
    this.watchSets = new Map();
    this.dim = null; // null | 'mine' | 'watch'
    this.bound = false;
    this.submitting = false;
    this.seenWins = null;
  }

  saveSel() { store.set(this.key, [...this.selected]); }
  /** Store key for a game's watch list; multi-game boards keep a list per game. */
  watchKeyFor(gameId) {
    const b = this.ctx.board;
    return b?.games?.length > 1 && gameId != null ? `${this.watchKey}_g${gameId}` : this.watchKey;
  }

  watchFor(gameId) {
    const key = this.watchKeyFor(gameId);
    if (!this.watchSets.has(key)) {
      const first = this.ctx.board?.games?.[0]?.id === gameId;
      // Lists saved before per-game watching belong to game 1.
      this.watchSets.set(key, new Set(store.get(key, first ? store.get(this.watchKey, []) : [])));
    }
    return this.watchSets.get(key);
  }

  /** Watched squares for the game currently shown. */
  get watch() { return this.watchFor(this.currentGame(this.ctx.board)?.id ?? null); }

  /** Watch lists for alerts: one list, or { gameId: [...] } for multi-game boards. */
  watchPayload() {
    const b = this.ctx.board;
    if (!(b?.games?.length > 1)) return [...this.watchFor(null)];
    return Object.fromEntries(b.games.map((g) => [g.id, [...this.watchFor(g.id)]]));
  }

  saveWatch() {
    const gid = this.currentGame(this.ctx.board)?.id ?? null;
    store.set(this.watchKeyFor(gid), [...this.watchFor(gid)]);
  }

  currentGame(b) {
    if (!b) return null;
    return b.games?.length > 1 ? b.games[this.numbersGameIndex(b)] : null;
  }

  /** Periods, winners and live leaders for the game currently shown. */
  gameScope(b) {
    const multi = b.games?.length > 1;
    const gi = multi ? this.numbersGameIndex(b) : 0;
    const game = multi ? b.games[gi] : (b.game || b.games?.[0] || null);
    const periods = multi ? b.periods.filter((p) => (p.gameIndex || 0) === gi) : b.periods;
    const winners = new Map();
    for (const p of periods) {
      if (!p.complete || p.square == null) continue;
      winners.set(p.square, [...(winners.get(p.square) || []), String(p.short || p.label).replace(/^G\d+ /, '')]);
    }
    const lives = multi ? (b.lives || []).filter((l) => l.gameId === game?.id) : (b.lives?.length ? b.lives : b.live ? [b.live] : []);
    return { multi, gi, game, periods, winners, lives };
  }

  /** Toast when a period ends on one of my or watched squares. */
  alertWins(b) {
    const wins = new Set(b.periods.filter((p) => p.complete && p.square != null).map((p) => `${p.key}:${p.square}`));
    if (this.seenWins) {
      for (const p of b.periods) {
        const k = `${p.key}:${p.square}`;
        if (!p.complete || p.square == null || this.seenWins.has(k)) continue;
        const sq = b.squares[p.square];
        if (sq?.m) toast(`🏆 Your square #${p.square + 1} won ${p.label}!`, 'ok');
        else if (this.watchFor(b.games?.length > 1 ? b.games[p.gameIndex || 0]?.id : null).has(p.square)) toast(`👁 Square #${p.square + 1}${sq?.n ? ` (${sq.n})` : ''} won ${p.label}!`, 'ok');
      }
    }
    this.seenWins = wins;
  }

  update(b) {
    const lost = [];
    for (const i of this.selected) {
      const sq = b.squares[i];
      if (!sq || sq.s !== 'a') { this.selected.delete(i); if (sq && !sq.m) lost.push(i + 1); }
    }
    if (!b.accepting && this.selected.size) this.selected.clear();
    if (lost.length) toast(`Square${lost.length > 1 ? 's' : ''} #${lost.join(', #')} ${lost.length > 1 ? 'were' : 'was'} just taken by someone else.`, 'err');
    this.saveSel();
    this.alertWins(b);
    $('#stats').innerHTML = String(this.statsHtml(b));
    $('#periods').innerHTML = String(this.periodsHtml(b));
    $('#sec-board').innerHTML = String(this.boardSection(b));
    this.renderBar();
    if (!this.bound) this.bind();
  }

  statsHtml(b) {
    if ((b.games?.length ? b.games : [b.game]).some((g) => g && g.state !== 'pre')) return '';
    const c = b.counts;
    return html`<div class="stats" aria-live="polite">
      <div class="stat"><b>${c.available}</b><span>Available</span></div>
      ${c.paid == null ? html`<div class="stat"><b>${c.taken}</b><span>Taken</span></div>` : html`<div class="stat"><b>${c.unpaid}</b><span>Reserved</span></div>
      <div class="stat"><b>${c.paid}</b><span>Paid</span></div>`}
      <div class="stat price"><b>${money(b.contest.priceCents)}</b><span>Per square</span></div>
    </div>`;
  }

  /** Print-only key in the side column: legend and (multi-game) every game's numbers. */
  printKey(b) {
    const c = b.contest;
    const gi = this.numbersGameIndex(b);
    const gameForNums = b.games?.[gi];
    return html`<div class="print-only print-key">
      <div class="print-legend small">
        <span><i class="l-a"></i>Open</span>
        ${c.showPaid ? html`<span><i class="l-u"></i>Unpaid</span><span><i class="l-p"></i>Paid</span>` : html`<span><i class="l-t"></i>Taken</span>`}
        ${b.mineCount ? html`<span><i class="l-m"></i>Yours</span>` : ''}
        ${this.watch.size ? html`<span><i class="l-w"></i>Watching</span>` : ''}
        ${this.gameScope(b).winners.size ? html`<span><i class="l-win"></i>Winner</span>` : ''}
      </div>
      ${b.digitsByGame ? html`<div class="small print-nums"><b>Board shows Game ${gi + 1} numbers (${gameForNums?.away?.abbr} @ ${gameForNums?.home?.abbr}).</b> Same squares, new numbers each game:
          ${b.digitsByGame.map((x, k) => html`<div><b>G${k + 1} ${b.games[k]?.away?.abbr} @ ${b.games[k]?.home?.abbr}</b> \u2014 ${axisLabels(c, b.games[k]).topAbbr}: <span class="mono">${x.top.map((t) => t.join('/')).join(' ')}</span> \u00b7 ${axisLabels(c, b.games[k]).leftAbbr}: <span class="mono">${x.left.map((t) => t.join('/')).join(' ')}</span></div>`)}</div>` : ''}
    </div>`;
  }

  periodsHtml(b, onlyGame = null) {
    if (!b.periods?.length) return onlyGame == null ? this.printKey(b) : '';
    const games = b.games?.length ? b.games : [b.game];
    const multi = games.length > 1;
    const strip = (gi) => {
      const g = games[gi];
      const list = b.periods.filter((p) => (p.gameIndex || 0) === gi);
      const live = (b.lives || []).find((l) => l.gameId === g?.id) || (!multi ? b.live : null);
      const liveIdx = g && (g.state === 'in' || g.state === 'half') ? list.findIndex((p) => !p.complete) : -1;
      return html`<div class="periods" style="margin-bottom:${multi ? '.5rem' : '1rem'}">${list.map((p, i) => {
        let who = html`<span class="muted">—</span>`;
        let cls = '';
        if (p.complete && p.winner) { who = html`🏆 ${p.winner.name}${p.winner.mine ? ' ★' : ''}`; cls = `done ${p.winner.mine ? 'mine' : ''}`; }
        else if (p.complete && p.rolled) { who = html`<span class="muted">Unsold · rolls over</span>`; cls = 'rolled'; }
        else if (p.complete && p.house) { who = html`<span class="muted">Unsold · to team</span>`; cls = 'rolled'; }
        else if (p.complete && p.pending) { who = html`<span class="muted">Awaiting numbers</span>`; }
        else if (i === liveIdx && live) { who = html`<span class="no-print">Leading: <b>${live.name || (live.square != null ? 'Unsold' : '?')}</b></span>`; cls = 'live'; }
        return html`<div class="period ${cls}">
          <div class="p-label"><span class="pl-full">${p.periodLabel || p.label}</span><span class="pl-short">${String(p.short || '').replace(/^G\d+ /, '')}</span></div>
          <div class="p-amt">${money(!p.complete && b.contest.payouts?.basis === 'sold' && p.fullBase > p.base ? p.fullBase + (p.amount - p.base) : p.amount)}${!p.complete && b.contest.payouts?.basis === 'sold' && p.fullBase > p.base ? html`<small class="p-proj" title="Based on a full board. Right now: ${money(p.amount)}">if sold out</small>` : ''}</div>
          <div class="p-who">${who}</div>
          ${p.complete && p.top != null ? html`<div class="p-score">${axisLabels(b.contest, g).topAbbr} ${p.top} · ${axisLabels(b.contest, g).leftAbbr} ${p.left}${p.square != null ? ` · #${p.square + 1}` : ''}</div>` : ''}
          ${p.complete && p.verify ? html`<div class="p-verify v-${p.verify}" title="${VERIFY_TIP[p.verify] || ''}">${VERIFY_LABEL[p.verify] || ''}</div>` : ''}
        </div>`;
      })}</div>`;
    };
    if (onlyGame != null) return strip(onlyGame);
    if (!multi) return html`${this.printKey(b)}${strip(0)}`;
    const active = this.numbersGameIndex(b);
    return html`${this.printKey(b)}<div class="game-strips">${games.map((g, gi) => html`<div class="game-strip ${gi === active ? 'gs-active' : ''}"><div class="gs-head"><b>Game ${gi + 1}</b> ${g.away.abbr} @ ${g.home.abbr} <span class="muted small">${g.state === 'pre' ? fmtDate(g.startTime, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : g.detail}</span></div>${strip(gi)}</div>`)}</div>`;
  }

  /** Multi-game boards print one page per game, each with that game's axis numbers and payouts. */
  printPagesHtml(b) {
    if (!(b.games?.length > 1)) return '';
    const keep = this.numGame;
    this.printing = true;
    const t = b.tenant;
    const logo = safeUrl(t.branding?.logo);
    try {
      return html`${b.games.map((g, gi) => {
        this.numGame = gi;
        return html`<section class="print-page">
          <header class="pp-head">${logo ? html`<img src="${logo}" alt="">` : ''}
            <div class="pp-titles"><div class="pp-team">${t.name}</div><div class="pp-title">${b.contest.title}</div></div>
            <div class="pp-game"><b>Game ${gi + 1} of ${b.games.length}</b><span>${g.away.name} @ ${g.home.name}</span>
              <small>${g.state === 'pre' ? fmtDate(g.startTime) : `${g.state === 'post' ? 'Final' : g.detail || 'Live'} · ${g.away.abbr} ${g.awayScore} – ${g.home.abbr} ${g.homeScore}`}</small></div></header>
          <div class="pp-body"><div class="pp-board">${this.boardSection(b)}</div>
            <aside class="pp-side">${this.printKey(b)}${b.periods?.length ? html`<h4>Game ${gi + 1} payouts</h4>${this.periodsHtml(b, gi)}` : ''}</aside></div>
        </section>`;
      })}`;
    } finally { this.numGame = keep; this.printing = false; }
  }

  /** Which game's numbers the board is showing (per-game numbers mode). */
  numbersGameIndex(b) {
    if (!(b.games?.length > 1)) return 0;
    if (this.numGame != null && this.numGame < b.games.length) return this.numGame;
    const gs = b.games || [];
    const liveIdx = gs.findIndex((g) => g.state === 'in' || g.state === 'half');
    if (liveIdx >= 0) return liveIdx;
    const next = gs.findIndex((g) => g.state === 'pre');
    return next >= 0 ? next : 0;
  }

  boardSection(b) {
    const c = b.contest;
    const n = c.grid;
    const gi = this.numbersGameIndex(b);
    const d = b.digitsByGame ? b.digitsByGame[gi] : b.digits;
    const gameForNums = b.games?.[gi];
    const live = b.games?.length > 1 ? (b.lives || []).find((l) => l.gameId === gameForNums?.id) || null : b.live;
    const topHl = d && live ? d.top.findIndex((cell) => cell.includes(live.top % 10)) : -1;
    const leftHl = d && live ? d.left.findIndex((cell) => cell.includes(live.left % 10)) : -1;
    const digit = (cell, hl) => (d ? html`<div class="digit ${hl ? 'hl' : ''}">${cell.join('·')}</div>` : html`<div class="digit hidden-digit" title="Numbers are drawn after the board closes">?</div>`);
    const scope = this.gameScope(b);
    const cells = [];
    // While picking on a multi-game board the axes are generic: the same squares play every game.
    const L = b.games?.length > 1 && b.accepting && !this.printing ? { top: c.topLabel, left: c.leftLabel } : axisLabels(c, gameForNums || b.game || b.games?.[0]);
    cells.push(html`<div class="top-title" style="grid-row:1;grid-column:3 / span ${n}">${L.top}</div>`);
    cells.push(html`<div class="left-title" style="grid-column:1;grid-row:3 / span ${n}">${L.left}</div>`);
    cells.push(html`<div class="corner no-print" style="grid-row:1 / span 2;grid-column:1 / span 2">
      ${b.mineCount ? html`<button type="button" class="corner-btn ${this.dim === 'mine' ? 'on' : ''}" data-action="dim" data-mode="mine" aria-pressed="${this.dim === 'mine'}" title="Highlight my squares">★ ${b.mineCount}</button>` : ''}
      ${this.watch.size ? html`<button type="button" class="corner-btn ${this.dim === 'watch' ? 'on' : ''}" data-action="dim" data-mode="watch" aria-pressed="${this.dim === 'watch'}" title="Highlight watched squares">👁 ${this.watch.size}</button>` : ''}
    </div>`);
    for (let j = 0; j < n; j++) cells.push(html`<div style="grid-row:2;grid-column:${j + 3}" class="digit-wrap">${digit(d ? d.top[j] : null, j === topHl)}</div>`);
    for (let r = 0; r < n; r++) {
      cells.push(html`<div style="grid-row:${r + 3};grid-column:2" class="digit-wrap">${digit(d ? d.left[r] : null, r === leftHl)}</div>`);
      for (let j = 0; j < n; j++) {
        const i = r * n + j;
        cells.push(this.squareHtml(b, b.squares[i], r + 3, j + 3, scope.lives.some((l) => l.square === i)));
      }
    }
    const multi = b.games?.length > 1;
    return html`
      ${b.accepting ? html`<div class="pick-strip no-print" role="note">
        ${b.entryDeadline ? html`<div class="ps-row"><span class="ps-when">⏰ Closes <b>${fmtDate(b.entryDeadline, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</b></span><span class="db-left ${new Date(b.entryDeadline) - Date.now() < 3600e3 ? 'soon' : ''}" data-countdown="${b.entryDeadline}">${timeLeft(b.entryDeadline)}</span></div>` : ''}
        <p class="ps-help">👆 Tap gray squares, then <b>Continue</b> <span class="muted">(max ${c.maxPerOrder})</span>${multi ? html` · 🎯 <b>same squares on all ${b.games.length} games</b>` : ''}</p>
      </div>` : ''}
      ${multi && !b.accepting ? html`<label class="game-picker no-print"><span>${b.digitsByGame ? 'Numbers for' : 'Showing'}</span>
        <span class="gp-select"><select data-numgame-select aria-label="Show the numbers for game">${b.games.map((g, k) => html`<option value="${k}" ${k === gi ? 'selected' : ''}>Game ${k + 1} · ${g.away.abbr} @ ${g.home.abbr}${g.state === 'in' || g.state === 'half' ? ' · LIVE' : g.state === 'post' ? ' · Final' : ''}</option>`)}</select></span></label>` : ''}
      <div class="board-scroller">
        <div class="board n${n} ${c.showPlayer ? 'has-player' : ''} ${this.dim ? `dim-${this.dim}` : ''}" style="--n:${n}" aria-label="${n} by ${n} squares board">${cells}</div>
      </div>
      <div class="legend board-legend no-print" aria-label="Legend">
        ${b.accepting ? html`<span><i class="l-a"></i>Available</span><span><i class="l-s"></i>Selected</span>` : ''}
        ${c.showPaid ? html`<span><i class="l-u"></i>Reserved / Unpaid</span><span><i class="l-p"></i>Paid</span>` : html`<span><i class="l-t"></i>Taken</span>`}
        ${b.mineCount ? html`<span><i class="l-m"></i>Yours</span>` : ''}
        ${this.watch.size ? html`<span><i class="l-w"></i>Watching</span>` : ''}
        ${scope.winners.size ? html`<span><i class="l-win"></i>Winner</span>` : ''}
        ${scope.lives.length ? html`<span><i class="l-live"></i>Leading now</span>` : ''}
        <span class="muted">Tap any square for details</span>
      </div>
      ${!d ? html`<p class="small muted no-print" style="margin-top:.5rem">🎲 The numbers (0–9) for each row and column are drawn randomly after the board closes.</p>` : ''}`;
  }

  squareHtml(b, sq, row, col, isLive) {
    const i = sq.i;
    const num = i + 1;
    const selected = this.selected.has(i) && sq.s === 'a';
    const cls = selected ? 'selected' : STATE_CLASS[sq.s];
    const wins = this.gameScope(b).winners.get(i);
    const w = wins ? html`<span class="wtag">${wins.join(' · ')}</span>` : '';
    let inner;
    let label;
    if (sq.s === 'a') {
      inner = selected ? html`<span><span class="num">${num}</span><span class="st">Selected</span></span>` : html`<span class="num">${num}</span>`;
      label = `Square ${num}, ${selected ? 'selected' : 'available'}`;
    } else {
      const status = sq.s === 'p' ? 'Paid' : sq.s === 'u' ? 'Unpaid' : '';
      const showPl = b.contest.showPlayer && sq.p;
      inner = html`<span class="corner-num">${num}</span><span class="sq-body"><span class="nm">${sq.n || 'Taken'}</span><span class="ini" aria-hidden="true">${sq.n ? initials(sq.n) : '•'}</span>${showPl ? html`<span class="pl">${sq.p}</span>${sq.pn ? html`<span class="pln" aria-hidden="true">${sq.pn}</span>` : ''}` : ''}${status ? html`<span class="st">${status}</span>` : ''}</span>`;
      label = `Square ${num}, taken${sq.n ? ` by ${sq.n}` : ''}${showPl ? `, supporting ${sq.p}` : ''}${status ? `, ${status.toLowerCase()}` : ''}${sq.m ? ', yours' : ''}${this.watch.has(i) ? ', watching' : ''}`;
    }
    return html`<button type="button" class="square ${cls} ${sq.m ? 'mine' : ''} ${this.watch.has(i) && !sq.m ? 'watched' : ''} ${wins ? 'winner' : ''} ${isLive ? 'live' : ''} ${sq.s !== 'a' ? 'locked' : ''}"
      style="grid-row:${row};grid-column:${col}" data-i="${i}" data-r="${row}" data-c="${col}" aria-label="${label}" aria-pressed="${selected}">${inner}${w}</button>`;
  }

  renderBar() {
    const bar = $('#checkout-bar');
    const b = this.ctx.board;
    const n = this.selected.size;
    bar.classList.toggle('show', n > 0);
    if (!n) return;
    const list = [...this.selected].sort((a, z) => a - z).map((i) => `#${i + 1}`).join(', ');
    bar.innerHTML = String(html`<div class="sum"><b>${n} square${n > 1 ? 's' : ''} · ${money(n * b.contest.priceCents)}</b><small>${list}</small></div>
      <button class="btn btn-ghost btn-sm" data-action="clear-sel">Clear</button>
      <button class="btn btn-primary" data-action="checkout">Continue →</button>`);
  }

  highlightMine() {
    this.dim = 'mine';
    this.update(this.ctx.board);
    document.querySelector('.square.mine')?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  }

  toggleWatch(i) {
    if (this.watch.has(i)) this.watch.delete(i); else this.watch.add(i);
    this.saveWatch();
    this.ctx.onWatchChange?.();
    if (!this.watch.size && this.dim === 'watch') this.dim = null;
    this.update(this.ctx.board);
    this.ctx.refreshMine?.();
  }

  /** Detail sheet for any square: owner, status, its numbers, results and watch toggle. */
  detail(i) {
    const b = this.ctx.board;
    const c = b.contest;
    const n = c.grid;
    const sq = b.squares[i];
    const r = Math.floor(i / n);
    const col = i % n;
    const d = b.digitsByGame ? b.digitsByGame[this.numbersGameIndex(b)] : b.digits;
    const topD = d ? d.top[col].join(' or ') : null;
    const leftD = d ? d.left[r].join(' or ') : null;
    const perGame = b.digitsByGame ? b.digitsByGame.map((g, k) => ({ g: b.games[k], L: axisLabels(c, b.games[k]), top: g.top[col].join(' or '), left: g.left[r].join(' or ') })) : null;
    const L = axisLabels(c, b.games?.[this.numbersGameIndex(b)] || b.game);
    const scope = this.gameScope(b);
    const wins = scope.periods.filter((p) => p.complete && p.square === i);
    const leadingIn = scope.lives.filter((l) => l.square === i);
    const leading = leadingIn[0];
    const status = sq.s === 'a' ? 'Available' : sq.s === 'p' ? 'Taken · Paid' : sq.s === 'u' ? 'Taken · Unpaid' : 'Taken';
    const watched = this.watch.has(i);
    const s = sheet({
      title: `Square #${i + 1}`,
      body: html`<div class="sq-detail">
        <div class="sq-detail-head">
          <span class="square ${STATE_CLASS[sq.s]} sq-detail-chip">${sq.s === 'a' ? html`<span class="num">${i + 1}</span>` : html`<span class="nm">${sq.n ? initials(sq.n) : '•'}</span>`}</span>
          <div><div class="sq-detail-name">${sq.s === 'a' ? 'Open square' : sq.n || 'Reserved'}${sq.m ? ' ★' : ''}</div>
            <div class="small muted">${status}${sq.m ? ' · This is your square' : ''}</div></div>
        </div>
        ${leadingIn.map((l) => html`<p class="notice ok small">🔥 Currently leading${l.gameTag && (b.games?.length > 1) ? ` ${l.gameTag}` : ''} — ${axisLabels(c, b.games?.find((g) => g.id === l.gameId) || b.game).topAbbr} ${l.top}, ${axisLabels(c, b.games?.find((g) => g.id === l.gameId) || b.game).leftAbbr} ${l.left}</p>`)}
        ${wins.length ? html`<p class="notice ok small">🏆 Won ${wins.map((p) => `${p.label} (${money(p.amount)})`).join(', ')}${scope.multi ? ` in Game ${scope.gi + 1}` : ''}</p>` : ''}
        <dl class="kv" style="margin:1rem 0">
          ${c.showPlayer && sq.p ? html`<dt>Supporting</dt><dd><b>${sq.p}</b></dd>` : ''}
          <dt>Row / column</dt><dd>Row ${r + 1}, column ${col + 1}</dd>
          <dt>${L.top}</dt><dd>${d ? html`score ends in <b class="big-digit">${topD}</b>` : html`<span class="muted">number drawn after the board closes</span>`}</dd>
          <dt>${L.left}</dt><dd>${d ? html`score ends in <b class="big-digit">${leftD}</b>` : html`<span class="muted">number drawn after the board closes</span>`}</dd>
        </dl>
        ${perGame ? html`<p class="small" style="margin:0 0 .4rem"><b>Your numbers change each game — same square:</b></p>
          <table class="table small" style="margin-bottom:.8rem"><thead><tr><th>Game</th><th>Top</th><th>Side</th></tr></thead><tbody>
          ${perGame.map((x, k) => html`<tr><td>G${k + 1} ${x.g?.away?.abbr} @ ${x.g?.home?.abbr}</td><td>${x.L.topAbbr} <b>${x.top}</b></td><td>${x.L.leftAbbr} <b>${x.left}</b></td></tr>`)}</tbody></table>` : ''}
        ${d && !perGame ? html`<p class="small muted">This square wins a period when the last digit of the ${L.top} score is ${topD} and the ${L.left} score is ${leftD} at the end of it.</p>` : ''}
        <div class="sheet-foot" style="flex-wrap:wrap">
          ${sq.s !== 'a' && !sq.m ? html`<button class="btn ${watched ? '' : 'btn-dark'} grow" data-watch-toggle="${i}">${watched ? 'Stop watching' : '👁 Watch this square'}</button>` : ''}
          ${sq.s === 'a' && b.accepting ? html`<button class="btn btn-primary grow" data-select="${i}">${this.selected.has(i) ? 'Remove from my picks' : 'Pick this square'}</button>` : ''}
          <button class="btn grow" data-close-detail>Close</button>
        </div>
      </div>`,
    });
    s.el.addEventListener('click', (e) => {
      const w = e.target.closest('[data-watch-toggle]');
      if (w) { this.toggleWatch(i); s.close(); toast(this.watch.has(i) ? `👁 Watching #${i + 1}` : `Stopped watching #${i + 1}`); }
      if (e.target.closest('[data-select]')) { s.close(); this.toggleSelect(i); }
      if (e.target.closest('[data-close-detail]')) s.close();
    });
  }

  toggleSelect(i) {
    const b = this.ctx.board;
    if (this.selected.has(i)) this.selected.delete(i);
    else {
      if (this.selected.size >= b.contest.maxPerOrder) { toast(`You can pick up to ${b.contest.maxPerOrder} squares at a time.`); return; }
      this.selected.add(i);
      navigator.vibrate?.(8);
    }
    this.saveSel();
    const el = document.querySelector(`.square[data-i="${i}"]`);
    if (el) el.outerHTML = String(this.squareHtml(b, b.squares[i], el.dataset.r, el.dataset.c, el.classList.contains('live')));
    this.renderBar();
  }

  /** Extra card for the "My squares" tab. */
  watchHtml() {
    const b = this.ctx.board;
    if (!this.watch.size) return '';
    const list = [...this.watch].sort((a, z) => a - z).filter((i) => b.squares[i]);
    const scope = this.gameScope(b);
    return html`<div class="card" style="margin-top:1rem"><h3 class="card-title">👁 Watching${scope.multi ? ` · Game ${scope.gi + 1} (${scope.game?.away?.abbr} @ ${scope.game?.home?.abbr})` : ''}</h3>
      <div class="mine-list">${list.map((i) => {
        const sq = b.squares[i];
        const wins = scope.periods.filter((p) => p.complete && p.square === i);
        return html`<button class="mine-item" style="text-align:left;background:#fff;cursor:pointer" data-detail="${i}">
          <div class="row between"><b>#${i + 1} · ${sq.n || (sq.s === 'a' ? 'Open' : 'Taken')}${b.contest.showPlayer && sq.p ? html` <span class="muted small">(${sq.p})</span>` : ''}</b>${scope.lives.some((l) => l.square === i) ? html`<span class="chip chip-live">Leading</span>` : ''}</div>
          ${wins.length ? html`<span class="small">🏆 ${wins.map((p) => String(p.short).replace(/^G\d+ /, '')).join(', ')}</span>` : ''}</button>`;
      })}</div></div>`;
  }

  bind() {
    // Keep the "time left" chip fresh; refresh the board when the deadline passes.
    setInterval(() => {
      for (const el of document.querySelectorAll('[data-countdown]')) {
        const left = new Date(el.dataset.countdown) - Date.now();
        el.textContent = timeLeft(el.dataset.countdown);
        el.classList.toggle('soon', left < 3600e3);
        if (left <= 0) this.ctx.refresh?.();
      }
    }, 30_000);
    this.bound = true;
    const app = $('#app');
    on(app, 'click', '.square[data-i]', (_e, el) => {
      const b = this.ctx.board;
      const i = Number(el.dataset.i);
      const sq = b.squares[i];
      if (sq.s !== 'a' || !b.accepting) { this.detail(i); return; }
      this.toggleSelect(i);
    });
    on(app, 'click', '[data-detail]', (_e, el) => this.detail(Number(el.dataset.detail)));
    on(app, 'change', '[data-numgame-select]', (_e, el) => { this.numGame = Number(el.value); this.update(this.ctx.board); });
    on(app, 'click', '[data-action=clear-sel]', () => { this.selected.clear(); this.saveSel(); this.update(this.ctx.board); });
    on(app, 'click', '[data-action=dim]', (_e, el) => { this.dim = this.dim === el.dataset.mode ? null : el.dataset.mode; this.update(this.ctx.board); });
    on(app, 'click', '[data-action=checkout]', () => this.checkout());
  }

  checkout() {
    const b = this.ctx.board;
    const c = b.contest;
    const idem = uid();
    const body = () => {
      const sel = [...this.selected].sort((a, z) => a - z);
      return html`<form class="checkout-form" novalidate>
        <div class="field"><span class="label">Your squares</span>
          <div class="sel-list">${sel.map((i) => html`<span class="sel-pill">#${i + 1}<button type="button" data-remove="${i}" aria-label="Remove square ${i + 1}">✕</button></span>`)}</div>
          ${b.games?.length > 1 ? html`<span class="hint">These squares count in all ${b.games.length} games (${b.games.map((g) => `${g.away.abbr} @ ${g.home.abbr}`).join(', ')})${b.digitsMode === 'per_game' ? ', with different numbers each game' : ''}.</span>` : ''}</div>
        <div class="total-line"><span>${sel.length} × ${money(c.priceCents)}</span><b>${money(sel.length * c.priceCents)}</b></div>
        ${participantFields(c, { roster: b.roster || [] })}
        <p class="error-text" data-error role="alert"></p>
        <div class="sheet-foot"><button type="submit" class="btn btn-primary btn-lg btn-block">Reserve ${sel.length} square${sel.length > 1 ? 's' : ''} · ${money(sel.length * c.priceCents)}</button></div>
      </form>`;
    };
    const s = sheet({ title: 'Reserve squares', body: body() });
    const wire = () => {
      const form = s.el.querySelector('form');
      wireParticipantForm(form);
      form.addEventListener('click', (e) => {
        const rm = e.target.closest('[data-remove]');
        if (!rm) return;
        this.selected.delete(Number(rm.dataset.remove));
        this.saveSel();
        this.update(this.ctx.board);
        if (!this.selected.size) { s.close(); return; }
        s.setBody(body());
        wire();
      });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (this.submitting) return;
        const err = form.querySelector('[data-error]');
        err.textContent = '';
        if (!form.reportValidity()) return;
        const p = readParticipant(form);
        const btn = form.querySelector('[type=submit]');
        const label = btn.textContent;
        this.submitting = true;
        btn.classList.add('is-busy');
        btn.textContent = 'Reserving…';
        try {
          const res = await api(`${this.ctx.api}/reservations`, { method: 'POST', body: { ...p, squares: [...this.selected], idempotencyKey: idem } });
          this.selected.clear();
          this.saveSel();
          s.setTitle('Reserved!');
          s.setBody(html`${receiptHtml(c, res.order)}<div class="sheet-foot"><button class="btn btn-dark btn-block" data-close-receipt>Back to the board</button></div>`);
          s.el.querySelector('[data-close-receipt]').addEventListener('click', () => s.close());
          await Promise.all([this.ctx.refresh(), this.ctx.refreshMine()]);
        } catch (ex) {
          err.textContent = ex.message;
          if (ex.status === 409) {
            for (const t of ex.data.taken || []) this.selected.delete(t);
            this.saveSel();
            await this.ctx.refresh().catch(() => {});
            if (!this.selected.size || ex.data.closed) { s.close(); toast(ex.message, 'err'); return; }
            s.setBody(body());
            wire();
            s.el.querySelector('[data-error]').textContent = ex.message;
          }
        } finally {
          this.submitting = false;
          if (btn.isConnected) { btn.classList.remove('is-busy'); btn.textContent = label; }
        }
      });
    };
    wire();
  }
}
