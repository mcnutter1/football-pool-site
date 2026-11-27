// Checkout form, receipt and payment panel shared by squares and pick'em pages.
import { boot, html, money, safeUrl, store, formToObject, esc } from './core.js';

const PROFILE_KEY = 'tph_profile';

export function methodLabel(c, m) {
  return m === 'venmo' ? 'Venmo' : m === 'cash' ? 'Cash' : c.payment.otherLabel || 'Other';
}

export function venmoLink(handle, cents, memo) {
  const q = new URLSearchParams({ txn: 'pay' });
  if (cents) q.set('amount', (cents / 100).toFixed(2));
  if (memo) q.set('note', memo);
  return `https://venmo.com/${encodeURIComponent(handle)}?${q}`;
}

function previewName(full) {
  const p = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (!p.length) return 'First L.';
  return `${p[0][0].toUpperCase()}${p[0].slice(1, 16)}${p.length > 1 ? ` ${p[p.length - 1][0].toUpperCase()}.` : ''}`;
}

export function participantFields(c, { extra = '', roster = [] } = {}) {
  const saved = store.get(PROFILE_KEY, {});
  const methods = c.payment.methods;
  const def = methods.includes(saved.paymentMethod) ? saved.paymentMethod : methods[0];
  const savedPick = roster.some((p) => String(p.id) === String(saved.playerId)) ? String(saved.playerId) : '';
  const playerField = roster.length
    ? html`<label class="field"><span>Player you're supporting</span>
        <select name="playerId" required data-player-select>
          <option value="">Choose a player…</option>
          ${roster.map((p) => html`<option value="${p.id}" ${savedPick === String(p.id) ? 'selected' : ''}>${p.label}</option>`)}
          <option value="other">Other / not listed</option>
        </select><span class="hint">Helps the team credit the right family.</span></label>
      <label class="field hidden" data-player-other><span>${c.collect.player_label}</span><input name="playerName" maxlength="60" autocomplete="off"></label>`
    : html`<label class="field"><span>${c.collect.player_label}</span>
      <input name="playerName" required maxlength="60" value="${saved.playerName || ''}" autocomplete="off"><span class="hint">Helps the team credit the right family. Never shown publicly.</span></label>`;
  return html`
    <label class="field"><span>Full name</span>
      <input name="fullName" autocomplete="name" required maxlength="80" value="${saved.fullName || ''}" placeholder="First and last name" autofocus></label>
    ${c.collect.phone ? html`<label class="field"><span>Phone number</span>
      <input name="phone" type="tel" inputmode="tel" autocomplete="tel" required maxlength="32" value="${saved.phone || ''}" placeholder="(610) 555-0123"></label>` : ''}
    ${c.collect.player ? playerField : ''}
    ${c.collect.email !== 'off' ? html`<label class="field"><span>Email ${c.collect.email === 'optional' ? html`<span class="muted">(optional — for your receipt)</span>` : ''}</span>
      <input name="email" type="email" inputmode="email" autocomplete="email" ${c.collect.email === 'required' ? 'required' : ''} maxlength="254" value="${saved.email || ''}"></label>` : ''}
    ${extra}
    <div class="field"><span class="label">How will you pay?</span>
      <div class="radio-cards">
        ${methods.map((m) => html`<label class="radio-card"><input type="radio" name="paymentMethod" value="${m}" ${m === def ? 'checked' : ''} required>
          ${m === 'venmo' ? html`<span>Venmo</span><small>${c.payment.venmoHandle ? `@${c.payment.venmoHandle}` : 'Scan the QR'}</small>` : m === 'cash' ? html`<span>Cash</span><small>Pay an organizer</small>` : html`<span>${c.payment.otherLabel || 'Other'}</span><small>See instructions</small>`}
        </label>`)}
      </div>
    </div>
    ${c.showNames ? html`<p class="notice small">Your spot will appear on the public board as <b data-preview-name>${previewName(saved.fullName)}</b>. ${c.showPlayer ? "Your player's number and first name show on your square; your phone stays private." : 'Phone and player name stay private.'}</p>` : ''}
    <details class="small muted" style="margin:.5rem 0 1rem"><summary style="cursor:pointer;font-weight:700">Privacy notice</summary><p class="pre" style="margin-top:.5rem">${c.privacyNotice}</p></details>
    <label class="check"><input type="checkbox" name="confirm" required>
      <span>I understand this reserves my spot and the organizer will mark it <b>paid</b> once they receive my payment, and I agree to the <a href="/terms" target="_blank" rel="noopener">Terms</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a> — including that the team may contact me about future fundraisers.</span></label>`;
}

export function wireParticipantForm(form) {
  const name = form.querySelector('[name=fullName]');
  const pv = form.querySelector('[data-preview-name]');
  if (name && pv) name.addEventListener('input', () => { pv.textContent = previewName(name.value); });
  const sel = form.querySelector('[data-player-select]');
  const other = form.querySelector('[data-player-other]');
  if (sel && other) {
    const sync = () => {
      const isOther = sel.value === 'other';
      other.classList.toggle('hidden', !isOther);
      other.querySelector('input').required = isOther;
    };
    sel.addEventListener('change', () => { sync(); if (sel.value === 'other') other.querySelector('input').focus(); });
    sync();
  }
}

export function readParticipant(form) {
  const o = formToObject(form);
  const playerId = o.playerId && o.playerId !== 'other' ? Number(o.playerId) : undefined;
  const out = { fullName: o.fullName, phone: o.phone, playerId, playerName: playerId ? undefined : o.playerName, email: o.email, paymentMethod: o.paymentMethod, confirm: form.querySelector('[name=confirm]')?.checked === true };
  store.set(PROFILE_KEY, { fullName: o.fullName, phone: o.phone, playerId: playerId || null, playerName: o.playerName, email: o.email, paymentMethod: o.paymentMethod });
  return out;
}

export function payInstructions(c, method, cents, memo) {
  const p = c.payment;
  if (method === 'venmo') {
    const uploaded = safeUrl(p.venmoQr);
    const gen = new URLSearchParams();
    if (cents) gen.set('amount', String(cents));
    if (memo) gen.set('note', memo);
    // With an amount/memo the generated code pre-fills the payment, so prefer it over an uploaded profile code.
    const qr = p.venmoHandle && (cents || !uploaded) ? `/api/t/${boot.tenant.slug}/c/${boot.contestSlug}/venmo-qr.svg${gen.toString() ? `?${gen}` : ''}` : uploaded;
    return html`<div class="center">
      ${qr ? html`<div class="qr-box"><img src="${qr}" alt="Venmo QR code for @${p.venmoHandle}"></div>` : html`<div class="qr-box qr-placeholder">Venmo QR code<br>not uploaded yet</div>`}
      ${p.venmoHandle ? html`<a class="venmo-handle" href="${venmoLink(p.venmoHandle, cents, memo || '')}" target="_blank" rel="noopener" title="Pay @${p.venmoHandle} in Venmo">@${p.venmoHandle} <span aria-hidden="true">↗</span></a>` : ''}
      ${p.venmoLast4 ? html`<p class="venmo-last4">If Venmo asks to confirm, the last 4 digits of the phone number are <b class="mono">${p.venmoLast4}</b></p>` : ''}
      ${memo ? html`<p class="small" style="margin:.5rem 0">Memo: <b class="mono">${memo}</b></p>` : ''}
      ${p.venmoHandle && cents ? html`<a class="btn btn-primary btn-block" style="--b-bg:#008CFF;--b-bd:#008CFF;--b-fg:#fff" href="${venmoLink(p.venmoHandle, cents, memo || '')}" target="_blank" rel="noopener">Open Venmo · ${money(cents)}</a>` : ''}
    </div>`;
  }
  if (method === 'cash') return html`<p class="pre">${p.cashInstructions || 'Give cash to a team organizer. Your square stays reserved until they mark it paid.'}</p>${memo ? html`<p class="small">Include reference <b class="mono">${memo}</b> with your cash.</p>` : ''}`;
  return html`<p class="pre">${p.otherInstructions || 'See the organizer for payment details.'}</p>`;
}

export function payPanel(c) {
  const p = c.payment;
  return html`<div class="pay-panel">
    <div class="pay-head"><span>How to pay</span><span>${money(c.priceCents)} ${c.type === 'squares' ? '/ square' : '/ entry'}</span></div>
    <div class="pay-body">
      ${p.methods.map((m) => html`<div class="pay-method"><h4>${methodLabel(c, m)}</h4>${payInstructions(c, m, 0, '')}</div>`)}
    </div>
  </div>`;
}

export function receiptHtml(c, order) {
  const items = c.type === 'squares'
    ? html`<div class="sel-list" style="justify-content:center">${order.squares.map((s) => html`<span class="mini-sq-tag">#${s.number}</span>`)}</div>`
    : html`<p><b>${order.entries.map((e) => e.name).join(', ')}</b></p>`;
  return html`<div class="receipt">
    <div class="check-icon">✓</div>
    <h3 style="text-transform:uppercase">You're on the board!</h3>
    <p class="muted small">Save your reference number</p>
    <div class="ref">${order.reference}</div>
    ${items}
    <dl class="kv" style="margin:1rem 0">
      <dt>Name on board</dt><dd>${order.displayName}</dd>
      <dt>Amount due</dt><dd>${money(order.amountCents)}</dd>
      <dt>Payment</dt><dd>${methodLabel(c, order.paymentMethod)} · <span class="pay-badge unpaid">Unpaid</span></dd>
    </dl>
    <div class="pay-panel" style="text-align:left"><div class="pay-head"><span>Pay now</span><span>${money(order.amountCents)}</span></div>
      <div class="pay-body">${payInstructions(c, order.paymentMethod, order.amountCents, order.memo)}</div></div>
    <p class="small muted" style="margin-top:1rem">Your ${c.type === 'squares' ? 'squares are' : 'entry is'} reserved now and will turn <b style="color:#16a34a">green</b> once an organizer confirms payment. This device will remember ${c.type === 'squares' ? 'your squares (★)' : 'your entry'}.</p>
  </div>`;
}

export function mineHtml(c, orders) {
  if (!orders) return html`<div class="spinner" style="margin:1rem auto"></div>`;
  return html`<div class="card"><h3 class="card-title">★ My ${c.type === 'squares' ? 'squares' : 'entries'}</h3>
    ${orders.length ? html`<div class="mine-list">${orders.map((o) => html`<div class="mine-item">
        <div class="row between"><b class="mono">${o.reference}</b><span class="small muted">${money(o.amountCents)} · ${methodLabel(c, o.paymentMethod)}</span></div>
        ${(() => {
          const due = c.type === 'squares' ? o.squares.filter((x) => !x.paid).length * c.priceCents : o.entries.filter((x) => !x.paid).length * c.priceCents;
          return o.paymentMethod === 'venmo' && c.payment.venmoHandle && due > 0
            ? html`<a class="btn btn-sm btn-block" style="--b-bg:#008CFF;--b-bd:#008CFF;--b-fg:#fff;margin:.4rem 0" href="${venmoLink(c.payment.venmoHandle, due, `${c.title} ${o.reference}`.slice(0, 60))}" target="_blank" rel="noopener">Pay ${money(due)} on Venmo</a>` : '';
        })()}
        ${c.type === 'squares'
          ? html`<div class="sqs">${o.squares.map((s) => html`<span class="mini-sq-tag ${s.paid ? 'paid' : ''}" title="${s.paid ? 'Paid' : 'Unpaid'}">#${s.number}</span>`)}</div>`
          : html`<div>${o.entries.map((e) => html`<div class="row between"><span>${e.name}</span><span class="pay-badge ${e.paid ? 'paid' : 'unpaid'}">${e.paid ? 'Paid' : 'Unpaid'}</span></div>`)}</div>`}
      </div>`)}</div>
      ${c.type === 'squares' ? html`<button class="btn btn-sm btn-outline btn-block" style="margin-top:.75rem" data-action="highlight-mine">Highlight my squares on the board</button>` : ''}`
    : html`<p class="muted small">Nothing yet on this device.</p>`}
    <details style="margin-top:.75rem"><summary class="small" style="cursor:pointer;font-weight:700">Reserved on another phone?</summary>
      <form class="stack" data-form="claim" style="margin-top:.6rem">
        <div class="grid-2">
          <label class="field"><span>Reference</span><input name="reference" placeholder="ABCD-EFGH" autocomplete="off" maxlength="9" style="text-transform:uppercase"></label>
          <label class="field"><span>Last 4 of phone</span><input name="phoneLast4" inputmode="numeric" maxlength="4" pattern="[0-9]{4}"></label>
        </div>
        <button class="btn btn-sm btn-dark">Add to this device</button>
      </form>
    </details>
  </div>`;
}

export { esc };
