// Squares board view: tap-to-select, sticky checkout, live winners.
import { $, api, boot, html, money, on, sheet, store, toast, uid } from './core.js';
import { participantFields, readParticipant, receiptHtml, wireParticipantForm } from './checkout.js';

const STATE_CLASS = { a: 'available', u: 'reserved-unpaid', p: 'reserved-paid' };

export class SquaresView {
  constructor(ctx) {
    this.ctx = ctx;
    this.key = `tph_sel_${boot.tenant.slug}_${boot.contestSlug}`;
    this.selected = new Set(store.get(this.key, []));
    this.zoom = store.get('tph_zoom', false);
    this.dim = false;
    this.bound = false;
    this.submitting = false;
  }

  saveSel() { store.set(this.key, [...this.selected]); }

  update(b) {
    const lost = [];
    for (const i of this.selected) {
      const sq = b.squares[i];
      if (!sq || sq.s !== 'a') { this.selected.delete(i); if (sq && !sq.m) lost.push(i + 1); }
    }
    if (!b.accepting && this.selected.size) this.selected.clear();
    if (lost.length) toast(`Square${lost.length > 1 ? 's' : ''} #${lost.join(', #')} ${lost.length > 1 ? 'were' : 'was'} just taken by someone else.`, 'err');
    this.saveSel();
    $('#stats').innerHTML = String(this.statsHtml(b));
    $('#periods').innerHTML = String(this.periodsHtml(b));
    $('#sec-board').innerHTML = String(this.boardSection(b));
    this.renderBar();
    if (!this.bound) this.bind();
  }

  statsHtml(b) {
    const c = b.counts;
    return html`<div class="stats" aria-live="polite">
      <div class="stat"><b>${c.available}</b><span>Available</span></div>
      <div class="stat"><b>${c.unpaid}</b><span>Reserved</span></div>
      <div class="stat"><b>${c.paid}</b><span>Paid</span></div>
      <div class="stat price"><b>${money(b.contest.priceCents)}</b><span>Per square</span></div>
    </div>`;
  }

  periodsHtml(b) {
    if (!b.periods?.length) return '';
    const g = b.game;
    const liveIdx = g && (g.state === 'in' || g.state === 'half') ? b.periods.findIndex((p) => !p.complete) : -1;
    return html`<div class="periods" style="margin-bottom:1rem">${b.periods.map((p, i) => {
      let who = html`<span class="muted">—</span>`;
      let cls = '';
      if (p.complete && p.winner) { who = html`🏆 ${p.winner.name}${p.winner.mine ? ' ★' : ''}`; cls = `done ${p.winner.mine ? 'mine' : ''}`; }
      else if (p.complete && p.rolled) { who = html`<span class="muted">Unsold · rolls over</span>`; cls = 'rolled'; }
      else if (p.complete && p.house) { who = html`<span class="muted">Unsold · to team</span>`; cls = 'rolled'; }
      else if (p.complete && p.pending) { who = html`<span class="muted">Awaiting numbers</span>`; }
      else if (i === liveIdx && b.live) { who = html`<span>Leading: <b>${b.live.name || (b.live.square != null ? 'Unsold' : '?')}</b></span>`; cls = 'live'; }
      return html`<div class="period ${cls}">
        <div class="p-label">${p.label}</div>
        <div class="p-amt">${money(p.amount)}</div>
        <div class="p-who">${who}</div>
        ${p.complete && p.top != null ? html`<div class="p-score">${b.contest.topLabel.split(' ')[0]} ${p.top} · ${b.contest.leftLabel.split(' ')[0]} ${p.left}${p.square != null ? ` · #${p.square + 1}` : ''}</div>` : ''}
      </div>`;
    })}</div>`;
  }

  boardSection(b) {
    const c = b.contest;
    const n = c.grid;
    const d = b.digits;
    const live = b.live;
    const topHl = d && live ? d.top.findIndex((cell) => cell.includes(live.top % 10)) : -1;
    const leftHl = d && live ? d.left.findIndex((cell) => cell.includes(live.left % 10)) : -1;
    const digit = (cell, hl) => (d ? html`<div class="digit ${hl ? 'hl' : ''}">${cell.join('·')}</div>` : html`<div class="digit hidden-digit" title="Numbers are drawn after the board closes">?</div>`);
    const cells = [];
    cells.push(html`<div class="top-title" style="grid-row:1;grid-column:3 / span ${n}">${c.topLabel}</div>`);
    cells.push(html`<div class="left-title" style="grid-column:1;grid-row:3 / span ${n}">${c.leftLabel}</div>`);
    cells.push(html`<div class="corner" style="grid-row:2;grid-column:2"></div>`);
    for (let j = 0; j < n; j++) cells.push(html`<div style="grid-row:2;grid-column:${j + 3}" class="digit-wrap">${digit(d ? d.top[j] : null, j === topHl)}</div>`);
    for (let r = 0; r < n; r++) {
      cells.push(html`<div style="grid-row:${r + 3};grid-column:2" class="digit-wrap">${digit(d ? d.left[r] : null, r === leftHl)}</div>`);
      for (let j = 0; j < n; j++) {
        const i = r * n + j;
        cells.push(this.squareHtml(b, b.squares[i], r + 3, j + 3, live && live.square === i));
      }
    }
    return html`
      <div class="board-tools">
        <div class="legend" aria-label="Legend">
          <span><i class="l-a"></i>Available</span><span><i class="l-s"></i>Selected</span>
          <span><i class="l-u"></i>Reserved / Unpaid</span><span><i class="l-p"></i>Paid</span>
          ${b.mineCount ? html`<span><i class="l-m"></i>Yours</span>` : ''}
        </div>
        <div class="row" style="gap:.4rem">
          ${b.mineCount ? html`<button class="btn btn-xs ${this.dim ? 'btn-dark' : ''}" data-action="toggle-dim" aria-pressed="${this.dim}">★ Mine (${b.mineCount})</button>` : ''}
          <div class="seg" role="group" aria-label="Board size">
            <button data-action="fit" aria-pressed="${!this.zoom}">Fit</button><button data-action="zoom" aria-pressed="${this.zoom}">Zoom</button>
          </div>
        </div>
      </div>
      ${!b.accepting ? html`<p class="notice no-print ${c.status === 'final' ? 'ok' : 'info'} small" style="margin-bottom:.6rem">${c.status === 'final' ? '🏁 This pool is final. Congratulations to the winners!' : b.acceptingReason}</p>` : html`<p class="small muted no-print" style="margin:0 0 .5rem">Tap the gray squares you want, then tap <b>Continue</b>. You can pick up to ${c.maxPerOrder} at a time.</p>`}
      <div class="board-scroller">
        <div class="board n${n} ${this.zoom ? 'zoom' : ''} ${this.dim ? 'dim-others' : ''}" style="--n:${n}" aria-label="${n} by ${n} squares board">${cells}</div>
      </div>
      ${!d ? html`<p class="small muted no-print" style="margin-top:.5rem">🎲 The numbers (0–9) for each row and column are drawn randomly after the board closes.</p>` : ''}`;
  }

  squareHtml(b, sq, row, col, isLive) {
    const i = sq.i;
    const num = i + 1;
    const selected = this.selected.has(i) && sq.s === 'a';
    const cls = selected ? 'selected' : STATE_CLASS[sq.s];
    const w = sq.w ? html`<span class="wtag">${sq.w.join(' · ')}</span>` : '';
    let inner;
    let label;
    if (sq.s === 'a') {
      inner = selected ? html`<span><span class="num">${num}</span><span class="st">Selected</span></span>` : html`<span class="num">${num}</span>`;
      label = `Square ${num}, ${selected ? 'selected' : 'available'}`;
    } else {
      const status = sq.s === 'p' ? 'Paid' : 'Unpaid';
      inner = html`<span class="corner-num">${num}</span><span style="min-width:0;max-width:100%"><span class="nm">${sq.n || 'Reserved'}</span><span class="st">${status}</span></span>`;
      label = `Square ${num}, reserved${sq.n ? ` by ${sq.n}` : ''}, ${status.toLowerCase()}${sq.m ? ', yours' : ''}`;
    }
    return html`<button type="button" class="square ${cls} ${sq.m ? 'mine' : ''} ${sq.w ? 'winner' : ''} ${isLive ? 'live' : ''} ${sq.s !== 'a' ? 'locked' : ''}"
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
    this.dim = true;
    this.update(this.ctx.board);
    document.querySelector('.square.mine')?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  }

  bind() {
    this.bound = true;
    const app = $('#app');
    on(app, 'click', '.square', (_e, el) => {
      const b = this.ctx.board;
      const i = Number(el.dataset.i);
      const sq = b.squares[i];
      if (sq.s !== 'a') {
        toast(`#${i + 1} · ${sq.n || 'Reserved'} · ${sq.s === 'p' ? 'Paid' : 'Unpaid'}${sq.m ? ' · yours ★' : ''}`);
        return;
      }
      if (!b.accepting) { toast(b.acceptingReason || 'This pool is not accepting entries.'); return; }
      if (this.selected.has(i)) this.selected.delete(i);
      else {
        if (this.selected.size >= b.contest.maxPerOrder) { toast(`You can pick up to ${b.contest.maxPerOrder} squares at a time.`); return; }
        this.selected.add(i);
        navigator.vibrate?.(8);
      }
      this.saveSel();
      el.outerHTML = String(this.squareHtml(b, sq, el.dataset.r, el.dataset.c, el.classList.contains('live')));
      this.renderBar();
    });
    on(app, 'click', '[data-action=clear-sel]', () => { this.selected.clear(); this.saveSel(); this.update(this.ctx.board); });
    on(app, 'click', '[data-action=fit]', () => { this.zoom = false; store.set('tph_zoom', false); this.update(this.ctx.board); });
    on(app, 'click', '[data-action=zoom]', () => { this.zoom = true; store.set('tph_zoom', true); this.update(this.ctx.board); });
    on(app, 'click', '[data-action=toggle-dim]', () => { this.dim = !this.dim; this.update(this.ctx.board); });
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
          <div class="sel-list">${sel.map((i) => html`<span class="sel-pill">#${i + 1}<button type="button" data-remove="${i}" aria-label="Remove square ${i + 1}">✕</button></span>`)}</div></div>
        <div class="total-line"><span>${sel.length} × ${money(c.priceCents)}</span><b>${money(sel.length * c.priceCents)}</b></div>
        ${participantFields(c)}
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
