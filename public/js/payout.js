// Winner's private prize page: choose how to be paid, or donate the prize back to the team.
import { $, api, boot, html, money, siteHeader } from './core.js';

const app = $('#app');
const token = location.pathname.split('/').filter(Boolean).pop();
const ICON = { venmo: '💙', cash: '💵', check: '🧾', zelle: '⚡', other: '✳️' };
const FIELD = {
  venmo: { label: 'Your Venmo username', placeholder: '@your-name', input: 'input' },
  zelle: { label: 'Zelle email or phone', placeholder: 'you@example.com', input: 'input' },
  check: { label: 'Mailing address for the check', placeholder: 'Street, City, State ZIP', input: 'textarea' },
  cash: { label: 'Anything we should know? (optional)', placeholder: 'e.g. I can pick it up at Saturday practice', input: 'input' },
  other: { label: 'How should we pay you?', placeholder: 'Tell us how', input: 'input' },
};

function page(body) {
  app.innerHTML = String(html`${siteHeader(boot.tenant, { title: 'Your prize' })}<main id="main" class="payout-wrap"><div class="card">${body}</div></main>`);
}

function done(d) {
  const r = d.reply;
  const settled = d.status === 'paid' || d.status === 'donated';
  page(html`<div class="center"><div class="po-icon">${d.status === 'donated' || r?.choice === 'donate' ? '💛' : '🏆'}</div>
    <h1>${settled ? (d.status === 'donated' ? 'Thank you for your donation!' : 'Your prize has been paid') : r?.choice === 'donate' ? 'Thank you for donating!' : "You're all set"}</h1>
    <p>${d.label} · <b>${money(d.amountCents)}</b> · ${d.contest}</p>
    ${r && !settled ? html`<p class="muted">${r.choice === 'donate' ? `${d.team} will confirm your donation shortly.` : html`We'll pay you via <b>${d.methods.find((m) => m.key === r.choice)?.label || r.choice}</b>${r.detail ? ` (${r.detail})` : ''}. You'll get an email once it's sent.`}</p>
      <button class="link-btn" data-change>Change my answer</button>` : ''}</div>`);
  app.querySelector('[data-change]')?.addEventListener('click', () => form(d));
}

function form(d) {
  const pick = d.reply?.choice || (d.methods.length === 1 ? d.methods[0].key : '');
  page(html`<div class="center"><div class="po-icon">🏆</div><h1>Congratulations, ${d.winner}!</h1>
      <p>You won <b>${d.label}</b> in ${d.team}'s ${d.contest}</p><div class="po-amount">${money(d.amountCents)}</div></div>
    ${d.message ? html`<div class="notice info">${d.message}</div>` : ''}
    <form class="stack" data-form style="margin-top:1rem">
      <fieldset class="po-choices"><legend class="label">How would you like to receive it?</legend>
        ${d.methods.map((m) => html`<label class="po-choice"><input type="radio" name="choice" value="${m.key}" ${pick === m.key ? 'checked' : ''} required><span>${ICON[m.key] || ''} ${m.label}</span></label>`)}
        ${d.donate ? html`<label class="po-choice po-donate"><input type="radio" name="choice" value="donate" ${pick === 'donate' ? 'checked' : ''}><span>💛 Donate it back to ${d.team}</span></label>` : ''}
      </fieldset>
      <div data-detail></div>
      <p class="small" data-error role="alert" style="color:var(--danger,#b91c1c)"></p>
      <button class="btn btn-primary btn-lg" type="submit" style="width:100%">Send my answer</button>
    </form>`);
  const f = app.querySelector('[data-form]');
  const detail = () => {
    const c = f.choice.value;
    const spec = FIELD[c];
    f.querySelector('[data-detail]').innerHTML = spec ? String(html`<label class="field"><span>${spec.label}</span>${spec.input === 'textarea'
      ? html`<textarea name="detail" rows="3" placeholder="${spec.placeholder}" maxlength="300"></textarea>`
      : html`<input name="detail" placeholder="${spec.placeholder}" maxlength="80" value="${d.reply?.choice === c ? d.reply.detail : ''}">`}</label>`) : '';
  };
  f.addEventListener('change', (e) => { if (e.target.name === 'choice') detail(); });
  detail();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const out = await api(`/payout/${token}`, { method: 'POST', body: { choice: f.choice.value, detail: f.detail?.value || '' } });
      done({ ...d, ...out });
    } catch (err) {
      f.querySelector('[data-error]').textContent = err.message;
      btn.disabled = false;
    }
  });
}

api(`/payout/${token}`)
  .then((d) => (['requested'].includes(d.status) ? form(d) : done(d)))
  .catch((err) => page(html`<div class="center"><h1>Hmm…</h1><p>${err.message}</p></div>`));
