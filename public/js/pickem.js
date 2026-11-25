// Pick'em view: tap a team to pick, optional confidence points, live standings.
import { $, api, boot, html, money, on, sheet, store, toast, uid, teamBadge, gameStateLabel, fmtDate } from './core.js';
import { participantFields, readParticipant, receiptHtml, wireParticipantForm } from './checkout.js';

export class PickemView {
  constructor(ctx) {
    this.ctx = ctx;
    this.key = `tph_picks_${boot.tenant.slug}_${boot.contestSlug}`;
    const saved = store.get(this.key, {});
    this.picks = saved.picks || {};
    this.conf = saved.conf || {};
    this.tb = saved.tb ?? '';
    this.bound = false;
  }

  save() { store.set(this.key, { picks: this.picks, conf: this.conf, tb: this.tb }); }

  games() { return this.ctx.board.games.filter((g) => g.state !== 'canceled'); }

  update(b) {
    if (!this.bound) {
      // Default to the standings tab once picks are locked.
      if (b.locked) this.ctx.setTab('standings');
      this.bound = true;
      this.bind();
    }
    $('#stats').innerHTML = String(html`<div class="stats">
      <div class="stat"><b>${b.counts.entries}</b><span>Entries</span></div>
      <div class="stat"><b>${b.counts.paid}</b><span>Paid</span></div>
      <div class="stat"><b>${money(b.pot.prizePool)}</b><span>Prize pool</span></div>
      <div class="stat price"><b>${money(b.contest.priceCents)}</b><span>Per entry</span></div></div>`);
    $('#periods').innerHTML = '';
    $('#sec-board').innerHTML = String(this.picksHtml(b));
    $('#sec-standings').innerHTML = String(this.standingsHtml(b));
    this.renderBar();
  }

  teamBtn(g, side, b) {
    const t = g[side];
    const picked = this.picks[g.id] === side;
    const editable = b.accepting;
    const result = g.winner ? (g.winner === side ? 'won' : g.winner === 'tie' ? '' : 'lost') : '';
    return html`<button type="button" class="team-btn ${result}" data-pick="${g.id}" data-side="${side}" aria-pressed="${picked}" ${editable ? '' : 'disabled'}
      style="--tc:${/^#[0-9a-f]{6}$/i.test(t.color || '') ? t.color : 'var(--brand)'}" aria-label="Pick ${t.name}">
      ${teamBadge(t)}<span class="tn">${t.rank ? html`<small>#${t.rank} </small>` : ''}${t.short || t.name}</span>
      ${t.record ? html`<span class="rec">${t.record}</span>` : ''}
      ${g.state !== 'pre' ? html`<span class="sc">${side === 'home' ? g.homeScore : g.awayScore}</span>` : ''}
    </button>`;
  }

  picksHtml(b) {
    const c = b.contest;
    const games = this.games();
    const n = games.length;
    const confOpts = (gid) => html`<div class="conf-row"><label for="conf-${gid}">Confidence</label>
      <select id="conf-${gid}" data-conf="${gid}"><option value="">–</option>${Array.from({ length: n }, (_, k) => n - k).map((v) => html`<option value="${v}" ${Number(this.conf[gid]) === v ? 'selected' : ''}>${v} pts</option>`)}</select></div>`;
    return html`
      ${!b.accepting ? html`<p class="notice ${c.status === 'final' ? 'ok' : 'info'} small" style="margin-bottom:.75rem">${c.status === 'final' ? '🏁 Final results are in!' : b.acceptingReason}</p>`
        : html`<p class="small muted" style="margin:0 0 .6rem">Tap the team you think will win each game${c.scoring === 'confidence' ? ', then rank your confidence (higher = more sure)' : ''}. Picks lock ${b.lockAt ? fmtDate(b.lockAt) : 'at kickoff'}.</p>`}
      <div class="games-list">${games.map((g) => html`<div class="game-card">
        <div class="g-head"><span>${g.name && !/ at | vs /i.test(g.name) ? g.name : fmtDate(g.startTime)}</span>
          ${g.state === 'in' || g.state === 'half' ? html`<span class="chip chip-live">${gameStateLabel(g)}</span>` : html`<span>${g.state === 'pre' ? (g.broadcast || '') : gameStateLabel(g)}</span>`}</div>
        <div class="g-teams">${this.teamBtn(g, 'away', b)}<span class="vs">@</span>${this.teamBtn(g, 'home', b)}</div>
        ${c.scoring === 'confidence' && b.accepting ? confOpts(g.id) : ''}
        ${c.tiebreaker && g.id === b.tbGameId && b.accepting ? html`<label class="field" style="margin:.75rem 0 0"><span>Tiebreaker: total points in this game</span>
          <input type="number" inputmode="numeric" min="0" max="250" data-tb value="${this.tb}" placeholder="e.g. 45"></label>` : ''}
      </div>`)}</div>`;
  }

  standingsHtml(b) {
    const games = b.games;
    const short = (g, side) => g[side].abbr || g[side].short;
    if (!b.entries.length) return html`<div class="card"><h3 class="card-title">Standings</h3><p class="muted">No entries yet — be the first!</p></div>`;
    return html`<div class="card"><h3 class="card-title">${b.allFinal ? '🏁 Final standings' : b.locked ? '📈 Live standings' : 'Entries'}</h3>
      ${!b.locked ? html`<p class="small muted">Everyone's picks are revealed when the first game kicks off.</p>` : ''}
      <div style="overflow-x:auto"><table class="leader-table">
        <thead><tr><th>#</th><th>Entry</th><th style="text-align:right">Pts</th></tr></thead>
        <tbody>${b.entries.map((e) => html`<tr class="${e.mine ? 'mine' : ''}">
          <td class="rank">${b.locked ? e.rank : ''}</td>
          <td><b>${e.entryName}</b>${e.mine ? ' ★' : ''} <span class="muted small">${e.name}</span> ${e.paid ? html`<span class="pay-badge paid">Paid</span>` : html`<span class="pay-badge unpaid">Unpaid</span>`}
            ${e.payout && b.allFinal ? html` <span class="chip chip-final">🏆 ${money(e.payout)}</span>` : ''}
            ${e.picks ? html`<div class="pick-dots">${games.map((g) => {
              const p = e.picks[g.id];
              if (!p) return '';
              const cls = g.winner ? (g.winner === p.pick ? 'w' : g.winner === 'tie' ? '' : 'l') : '';
              return html`<span class="pick-dot ${cls}">${short(g, p.pick)}${p.confidence ? `·${p.confidence}` : ''}</span>`;
            })}${e.tiebreaker != null ? html`<span class="pick-dot">TB ${e.tiebreaker}</span>` : ''}</div>` : ''}
          </td>
          <td class="pts">${e.score}<div class="tiny muted">${e.correct} right</div></td>
        </tr>`)}</tbody></table></div></div>`;
  }

  complete() {
    const b = this.ctx.board;
    const games = this.games();
    const picked = games.filter((g) => this.picks[g.id]).length;
    let ok = picked === games.length;
    if (b.contest.scoring === 'confidence') ok = ok && games.every((g) => this.conf[g.id]);
    if (b.contest.tiebreaker) ok = ok && this.tb !== '' && this.tb != null;
    return { picked, total: games.length, ok };
  }

  renderBar() {
    const bar = $('#checkout-bar');
    const b = this.ctx.board;
    if (!b.accepting) { bar.classList.remove('show'); return; }
    const { picked, total, ok } = this.complete();
    bar.classList.toggle('show', picked > 0);
    bar.innerHTML = String(html`<div class="sum"><b>${picked} of ${total} picked</b><small>${ok ? `Entry ${money(b.contest.priceCents)}` : b.contest.tiebreaker && picked === total ? 'Add your tiebreaker' : 'Keep going…'}</small></div>
      <button class="btn btn-ghost btn-sm" data-action="clear-picks">Clear</button>
      <button class="btn btn-primary" data-action="submit-picks" ${ok ? '' : 'disabled'}>Submit →</button>`);
  }

  bind() {
    const app = $('#app');
    on(app, 'click', '[data-pick]', (_e, el) => {
      const gid = el.dataset.pick;
      this.picks[gid] = el.dataset.side;
      this.save();
      for (const btn of app.querySelectorAll(`[data-pick="${gid}"]`)) btn.setAttribute('aria-pressed', String(btn.dataset.side === el.dataset.side));
      navigator.vibrate?.(8);
      this.renderBar();
    });
    on(app, 'change', '[data-conf]', (_e, el) => {
      const gid = el.dataset.conf;
      const val = Number(el.value) || null;
      const prev = this.conf[gid] || null;
      // Swap if another game already uses this value.
      for (const [k, v] of Object.entries(this.conf)) if (k !== gid && Number(v) === val) this.conf[k] = prev;
      this.conf[gid] = val;
      this.save();
      this.update(this.ctx.board);
    });
    on(app, 'input', '[data-tb]', (_e, el) => { this.tb = el.value; this.save(); this.renderBar(); });
    on(app, 'click', '[data-action=clear-picks]', () => { this.picks = {}; this.conf = {}; this.tb = ''; this.save(); this.update(this.ctx.board); });
    on(app, 'click', '[data-action=submit-picks]', () => this.submit());
  }

  submit() {
    const b = this.ctx.board;
    const c = b.contest;
    const idem = uid();
    const games = this.games();
    const s = sheet({
      title: 'Submit your picks',
      body: html`<form novalidate>
        <div class="field"><span class="label">Your picks</span><div class="pick-dots">${games.map((g) => html`<span class="pick-dot">${g[this.picks[g.id]]?.abbr || '?'}${c.scoring === 'confidence' ? `·${this.conf[g.id]}` : ''}</span>`)}
          ${c.tiebreaker ? html`<span class="pick-dot">TB ${this.tb}</span>` : ''}</div></div>
        <div class="total-line"><span>1 entry</span><b>${money(c.priceCents)}</b></div>
        ${participantFields(c, { roster: b.roster || [], extra: html`<label class="field"><span>Entry name <span class="muted">(optional)</span></span><input name="entryName" maxlength="40" placeholder="e.g. Grandpa Joe's Picks"></label>` })}
        <p class="error-text" data-error role="alert"></p>
        <div class="sheet-foot"><button class="btn btn-primary btn-lg btn-block" type="submit">Submit entry · ${money(c.priceCents)}</button></div>
      </form>`,
    });
    const form = s.el.querySelector('form');
    wireParticipantForm(form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!form.reportValidity()) return;
      const btn = form.querySelector('[type=submit]');
      btn.classList.add('is-busy');
      try {
        const p = readParticipant(form);
        const res = await api(`${this.ctx.api}/entries`, {
          method: 'POST',
          body: { ...p, entryName: form.entryName.value, picks: this.picks, confidence: this.conf, tiebreaker: this.tb === '' ? null : Number(this.tb), idempotencyKey: idem },
        });
        this.picks = {}; this.conf = {}; this.tb = ''; this.save();
        s.setTitle('Entry submitted!');
        s.setBody(html`${receiptHtml(c, res.order)}<div class="sheet-foot"><button class="btn btn-dark btn-block" data-close-receipt>Done</button></div>`);
        s.el.querySelector('[data-close-receipt]').addEventListener('click', () => { s.close(); this.ctx.setTab('standings'); });
        await Promise.all([this.ctx.refresh(), this.ctx.refreshMine()]);
      } catch (ex) {
        form.querySelector('[data-error]').textContent = ex.message;
        if (ex.data?.closed) { await this.ctx.refresh().catch(() => {}); toast(ex.message, 'err'); }
      } finally { btn.classList.remove('is-busy'); }
    });
  }
}
