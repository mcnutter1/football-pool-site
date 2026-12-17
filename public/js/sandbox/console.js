// Full-page sandbox console (all teams). Each team admin also has these tools under 🧪 Sandbox.
import { $, html, loadMe } from '../core.js';
import { mountSandbox } from './panel.js';

const app = $('#app');

async function init() {
  const me = await loadMe();
  if (!me.user) {
    app.innerHTML = String(html`<main id="main" class="auth-wrap"><div class="auth-card"><h1>Sandbox</h1>
      <p>Platform admins: open the sandbox from the <b>Platform</b> console on the main site for one-click sign-in, or sign in with a sandbox account.</p>
      <a class="btn btn-primary" href="/login?next=/sandbox">Sign in</a></div></main>`);
    return;
  }
  if (!me.user.isPlatformAdmin) {
    app.innerHTML = String(html`<main id="main" class="auth-wrap"><div class="auth-card"><h1>Sandbox</h1>
      <p>Sandbox controls are for platform admins. You can still test any page and leave feedback with the 💬 button.</p></div></main>`);
    return;
  }
  app.innerHTML = String(html`<div class="platform sbx-console"><main id="main"></main></div>`);
  await mountSandbox($('#main'), {
    me,
    header: html`<header class="platform-head"><div><h1>🧪 Sandbox console</h1><p class="muted small">Every sandbox team. Open a team's admin to test it like a real team site.</p></div>
      <div class="row" style="gap:.5rem">${me.tenants.map((t) => html`<a class="btn btn-sm" href="${t.adminUrl}">${t.name} admin</a>`)}<a class="btn btn-sm" href="/platform">Platform</a></div></header>`,
  });
}

init().catch((err) => { app.innerHTML = String(html`<main id="main" class="auth-wrap"><div class="auth-card"><h1>Sandbox</h1><p>${err.message}</p></div></main>`); });
