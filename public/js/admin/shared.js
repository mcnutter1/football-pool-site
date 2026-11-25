// State shared across admin modules (kept separate from the entry module to avoid duplicate instances).
import { $, boot, html, money } from '../core.js';

export const T = boot.tenant.slug;
export const ROOT = `${boot.base}/admin`;
export const ctx = { me: null, info: null };

let router = () => {};
export const setRouter = (fn) => { router = fn; };

export function navigate(path, { replace = false } = {}) {
  const url = path.startsWith(ROOT) ? path : `${ROOT}${path}`;
  history[replace ? 'replaceState' : 'pushState']({}, '', url);
  router();
}
export const view = () => $('#view');
export const setView = (h) => { view().innerHTML = String(h); window.scrollTo(0, 0); };

const PERIODS = [['q1', '1st Quarter'], ['q2', 'Halftime'], ['q3', '3rd Quarter'], ['final', 'Final']];

/** Mirrors server potInfo(): live dollar preview of quarter payouts while editing. */
export function payoutPreview({ priceCents, cells, sold, mode, poolPct, basis, periods, games = 1 }) {
  const n = Math.max(1, games);
  const calc = (count) => {
    const each = mode === 'fixed' ? PERIODS.reduce((a, [k]) => a + (periods[k] || 0), 0) : null;
    const pool = mode === 'fixed' ? each * n : Math.floor(((basis === 'full' ? cells : count) * priceCents * poolPct) / 100);
    const gamePool = mode === 'fixed' ? each : Math.floor(pool / n);
    const active = PERIODS.filter(([k]) => (periods[k] || 0) > 0);
    let used = 0;
    const amounts = active.map(([k, label], i) => {
      const amt = mode === 'fixed' ? periods[k] : i === active.length - 1 ? gamePool - used : Math.floor((gamePool * periods[k]) / 100);
      used += amt;
      return [label, amt];
    });
    return { pool, amounts, gross: count * priceCents };
  };
  const now = calc(sold);
  const full = calc(cells);
  const showFull = mode !== 'fixed' && basis === 'sold' && sold < cells;
  const sum = mode === 'fixed' ? null : PERIODS.reduce((a, [k]) => a + (periods[k] || 0), 0);
  return html`<div class="notice ${sum != null && sum !== 100 ? 'warn' : 'info'}" style="margin-top:.25rem">
    <b>Payout preview</b>${n > 1 ? html` — <b>${n} games</b> share one board; prizes below are paid <b>for each game</b>` : ''}${sum != null && sum !== 100 ? html` — quarter percentages add up to ${sum}%, they must total 100%` : ''}
    <table class="table" style="margin-top:.5rem;background:transparent"><thead><tr><th></th><th>${mode === 'fixed' ? 'Prize' : basis === 'full' ? 'Prize (full board)' : `Now (${sold} sold)`}</th>${showFull ? html`<th>If all ${cells} sell</th>` : ''}</tr></thead>
      <tbody>${now.amounts.map(([label, amt], i) => html`<tr><td>${label}${n > 1 ? ' (each game)' : ''}</td><td><b>${money(amt)}</b></td>${showFull ? html`<td>${money(full.amounts[i][1])}</td>` : ''}</tr>`)}
        <tr><td><b>Total prizes${n > 1 ? ` (all ${n} games)` : ''}</b></td><td><b>${money(now.pool)}</b></td>${showFull ? html`<td>${money(full.pool)}</td>` : ''}</tr>
        <tr><td>Team keeps</td><td>${money(Math.max(0, now.gross - now.pool))}</td>${showFull ? html`<td>${money(Math.max(0, full.gross - full.pool))}</td>` : ''}</tr></tbody></table>
    ${mode !== 'fixed' && basis === 'full' && full.pool > now.gross ? html`<p class="small" style="margin:.4rem 0 0">⚠️ Prizes are paid as if all ${cells} squares sell — with ${sold} sold, the team would cover ${money(full.pool - now.gross)} beyond what's collected.</p>` : ''}
  </div>`;
}
/** Replace #view with a clean node so delegated listeners from the previous page don't pile up. */
export function freshView() {
  const old = view();
  const el = old.cloneNode(false);
  old.replaceWith(el);
  return el;
}
