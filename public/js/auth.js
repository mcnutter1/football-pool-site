// Sign in, sign up, password reset, email verify and invite acceptance.
import { $, api, boot, html, loadMe, setCsrf, safeUrl, toast } from './core.js';

const app = $('#app');
const q = new URLSearchParams(location.search);
const tenant = boot.tenant;
const base = boot.base || '';
const domain = boot.baseDomain;

const brand = () => html`<a class="auth-brand" href="${tenant ? `${base}/` : '/'}">
  ${tenant?.branding?.logo ? html`<img src="${safeUrl(tenant.branding.logo)}" alt="">` : html`<span class="mk-mark">TP</span>`}
  <b>${tenant ? tenant.name : html`TeamPool<span style="color:var(--brand)">Hub</span>`}</b></a>`;

function page(inner, wide = false) {
  app.innerHTML = String(html`<main id="main" class="auth-wrap"><div class="auth-card ${wide ? 'wide' : ''}">${brand()}${inner}</div></main>`);
}

const safeNext = (n) => (n && /^\/(?!\/)/.test(n) ? n : null);

// New team subdomains get their own TLS certificate within seconds; wait for it before redirecting.
async function goToNewSite(slug, url) {
  page(html`<h1>Setting up your site</h1><p class="center muted">Securing <b>${slug}.${domain}</b> with HTTPS…</p><div class="spinner" style="margin:1.5rem auto"></div>`);
  for (let i = 0; i < 45; i++) {
    const r = await api(`/auth/site-ready?slug=${encodeURIComponent(slug)}`).catch(() => null);
    if (r?.ready) return location.assign(url);
    await new Promise((res) => setTimeout(res, 2000));
  }
  page(html`<h1>Almost there</h1><p class="center">Your site is created. HTTPS for <b>${slug}.${domain}</b> is still being set up — try this link in a minute:</p>
    <p class="center"><a class="btn btn-primary" href="${url}">Open my site</a></p>`);
}

function bindForm(onSubmit) {
  const form = app.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    const err = form.querySelector('[data-error]');
    const btn = form.querySelector('[type=submit]');
    err.textContent = '';
    btn.classList.add('is-busy');
    try { await onSubmit(form); } catch (ex) { err.textContent = ex.message; } finally { btn.classList.remove('is-busy'); }
  });
  return form;
}

function afterLogin(me) {
  setCsrf(me.csrf);
  const next = safeNext(q.get('next'));
  if (next) return location.assign(next);
  if (tenant) return location.assign(`${base}/admin`);
  if (me.tenants.length === 1) return location.assign(me.tenants[0].adminUrl);
  chooser(me);
}

function chooser(me) {
  page(html`<h1>Your sites</h1>
    ${me.tenants.length ? html`<div class="stack">${me.tenants.map((t) => html`<a class="btn btn-outline btn-block btn-lg" href="${t.adminUrl}">${t.name} <span class="muted small">${t.role}</span></a>`)}</div>`
      : html`<p class="muted center">You don't manage any team sites yet.</p>`}
    <hr style="border:0;border-top:1px solid var(--line);margin:1.25rem 0">
    <form class="stack" novalidate>
      <h3>Create another team site</h3>
      <label class="field"><span>Team or organization name</span><input name="name" required maxlength="80"></label>
      <label class="field"><span>Site address</span><div class="input-prefix"><input name="slug" required maxlength="40" pattern="[a-z0-9-]{2,40}" style="border-radius:12px 0 0 12px!important"><b style="border-radius:0 12px 12px 0;border-left:0;border-right:1.5px solid var(--line-2)">.${domain}</b></div></label>
      <p class="error-text" data-error></p>
      <button class="btn btn-primary btn-block" type="submit">Create site</button>
    </form>
    ${me.user?.isPlatformAdmin ? html`<p class="auth-alt"><a href="/platform">Platform admin →</a></p>` : ''}`);
  bindForm(async (f) => {
    const r = await api('/auth/tenants', { method: 'POST', body: { name: f.name.value, slug: f.slug.value.toLowerCase() } });
    await goToNewSite(r.slug, r.adminUrl);
  });
}

function checkEmail(email, site) {
  page(html`<div class="center"><div style="font-size:3rem">📧</div><h1>Check your email</h1>
    <p>We sent a confirmation link to <b>${email}</b>.${site ? html` Click it to activate <b>${site}</b> and sign in.` : ' Click it to finish signing in.'}</p>
    <p class="small muted">The link expires in 3 days. Check spam if you don't see it in a minute.</p>
    <p><button class="btn" data-resend>Resend confirmation email</button></p>
    <p class="auth-alt"><a href="${base}/login">Back to sign in</a></p></div>`);
  app.querySelector('[data-resend]').addEventListener('click', async (e) => {
    e.target.classList.add('is-busy');
    try { await api('/auth/resend-confirmation', { method: 'POST', body: { email } }); toast('Sent — check your inbox', 'ok'); } catch (err) { toast(err.message, 'err'); }
    e.target.classList.remove('is-busy');
  });
}

async function login() {
  const me = await loadMe();
  if (me.user && q.get('logout')) await api('/auth/logout', { method: 'POST' }).catch(() => {});
  else if (me.user && q.get('choose')) return chooser(me);
  else if (me.user) return afterLogin(me);
  page(html`<h1>Organizer sign in</h1>
    <form novalidate>
      <label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" required autofocus></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
      <p class="error-text" data-error role="alert"></p>
      <button class="btn btn-primary btn-lg btn-block" type="submit">Sign in</button>
    </form>
    <p class="auth-alt"><a href="${base}/forgot">Forgot password?</a></p>
    <p class="auth-alt">New here? <a href="${boot.apex}signup">Create a team site</a></p>`);
  bindForm(async (f) => {
    try {
      const me2 = await api('/auth/login', { method: 'POST', body: { email: f.email.value, password: f.password.value } });
      afterLogin(me2);
    } catch (err) {
      if (err.data?.unverified) return checkEmail(f.email.value);
      throw err;
    }
  });
}

async function signup() {
  page(html`<h1>Create your team site</h1>
    <p class="center muted">Free to start. Takes about a minute.</p>
    <form novalidate>
      <label class="field"><span>Team or organization name</span><input name="orgName" required maxlength="80" placeholder="Allentown Redbirds 8U" autofocus></label>
      <label class="field"><span>Site address</span>
        <div class="input-prefix"><input name="slug" required maxlength="40" pattern="[a-z0-9][a-z0-9-]{0,38}[a-z0-9]" autocapitalize="none" spellcheck="false" style="border-radius:12px 0 0 12px!important"><b style="border-radius:0 12px 12px 0;border-left:0;border-right:1.5px solid var(--line-2)">.${domain}</b></div>
        <div class="slug-preview" data-slug-status>Pick a short name — letters, numbers and dashes.</div></label>
      <label class="field"><span>Tagline <span class="muted">(optional)</span></span><input name="tagline" maxlength="80" placeholder="Travel Baseball"></label>
      <div class="grid-2">
        <label class="field"><span>Your name</span><input name="name" autocomplete="name" required maxlength="80"></label>
        <label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" required></label>
      </div>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="new-password" required minlength="8"><span class="hint">At least 8 characters.</span></label>
      <p class="error-text" data-error role="alert"></p>
      <button class="btn btn-primary btn-lg btn-block" type="submit">Create my site</button>
      <p class="small muted" style="text-align:center;margin:.6rem 0 0">By creating a site you agree to the <a href="/terms" target="_blank" rel="noopener">Terms</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</p>
      <p class="tiny muted center" style="margin-top:.75rem">Organizers are responsible for following local fundraising and gaming laws.</p>
    </form>
    <p class="auth-alt">Already have an account? <a href="/login">Sign in</a></p>`, true);
  const form = bindForm(async (f) => {
    const r = await api('/auth/signup', { method: 'POST', body: { orgName: f.orgName.value, slug: f.slug.value.toLowerCase(), tagline: f.tagline.value, name: f.name.value, email: f.email.value, password: f.password.value } });
    if (r.verify) return checkEmail(r.email, `${r.slug}.${domain}`);
    setCsrf(r.csrf);
    await goToNewSite(r.slug, r.redirect);
  });
  let touched = false;
  let timer;
  const status = form.querySelector('[data-slug-status]');
  const check = () => {
    clearTimeout(timer);
    const s = form.slug.value.toLowerCase();
    if (!s) { status.textContent = 'Pick a short name — letters, numbers and dashes.'; return; }
    timer = setTimeout(async () => {
      const r = await api(`/auth/slug-available?slug=${encodeURIComponent(s)}`).catch(() => null);
      if (!r || form.slug.value.toLowerCase() !== s) return;
      status.innerHTML = String(html`<b>${s}.${domain}</b> — ${r.available ? html`<span class="ok">available ✓</span>` : html`<span class="bad">not available</span>`}`);
    }, 250);
  };
  form.orgName.addEventListener('input', () => {
    if (touched) return;
    form.slug.value = form.orgName.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    check();
  });
  form.slug.addEventListener('input', () => { touched = true; form.slug.value = form.slug.value.toLowerCase().replace(/[^a-z0-9-]/g, ''); check(); });
}

function forgot() {
  page(html`<h1>Reset password</h1>
    <form novalidate><p class="muted center">We'll email you a reset link.</p>
      <label class="field"><span>Email</span><input name="email" type="email" required autofocus></label>
      <p class="error-text" data-error></p>
      <button class="btn btn-primary btn-block btn-lg" type="submit">Send reset link</button></form>
    <p class="auth-alt"><a href="${base}/login">Back to sign in</a></p>`);
  bindForm(async (f) => {
    const r = await api('/auth/forgot', { method: 'POST', body: { email: f.email.value } });
    app.querySelector('form').innerHTML = String(html`<p class="notice ok">${r.message}</p>`);
  });
}

function reset() {
  page(html`<h1>New password</h1>
    <form novalidate><label class="field"><span>New password</span><input name="password" type="password" autocomplete="new-password" required minlength="8" autofocus></label>
      <p class="error-text" data-error></p><button class="btn btn-primary btn-block btn-lg" type="submit">Save password</button></form>`);
  bindForm(async (f) => {
    const me = await api('/auth/reset', { method: 'POST', body: { token: q.get('token'), password: f.password.value } });
    toast('Password updated', 'ok');
    afterLogin(me);
  });
}

async function verify() {
  page(html`<h1>Confirming…</h1><div class="spinner" style="margin:1rem auto"></div>`);
  try {
    const r = await api('/auth/verify', { method: 'POST', body: { token: q.get('token') } });
    setCsrf(r.csrf);
    if (r.slug) return goToNewSite(r.slug, r.redirect);
    page(html`<h1>Email confirmed ✓</h1><p class="center"><a class="btn btn-primary" href="/login">Continue</a></p>`);
  } catch (err) {
    page(html`<h1>Hmm…</h1><p class="notice danger">${err.message}</p><p class="center">Already confirmed? <a class="btn" href="/login">Sign in</a></p>`);
  }
}

async function invite() {
  const token = q.get('token');
  let info;
  try { info = await api(`/auth/invite?token=${encodeURIComponent(token || '')}`); } catch (err) {
    return page(html`<h1>Invite</h1><p class="notice danger">${err.message}</p>`);
  }
  page(html`<h1>Join ${info.tenantName}</h1>
    <p class="center muted">You've been invited to help manage pools as <b>${info.email}</b>.</p>
    <form novalidate>
      ${info.hasAccount ? '' : html`<label class="field"><span>Your name</span><input name="name" required maxlength="80" autofocus></label>`}
      <label class="field"><span>${info.hasAccount ? 'Your TeamPoolHub password' : 'Choose a password'}</span><input name="password" type="password" required minlength="8" autocomplete="${info.hasAccount ? 'current-password' : 'new-password'}"></label>
      <p class="error-text" data-error></p>
      <button class="btn btn-primary btn-block btn-lg" type="submit">Accept invite</button></form>`);
  bindForm(async (f) => {
    const r = await api('/auth/invite/accept', { method: 'POST', body: { token, name: f.name?.value, password: f.password.value } });
    location.assign(r.redirect);
  });
}

({ login, signup, forgot, reset, verify, invite }[boot.page] || login)();
