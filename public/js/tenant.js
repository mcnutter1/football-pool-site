// Tenant home: list of pools.
import { $, api, boot, html, money, siteHeader, statusChip, teamBadge, gameStateLabel, loadMe } from './core.js';

const app = $('#app');

function card(c) {
  const g = c.game;
  const pct = c.total ? Math.round((c.sold / c.total) * 100) : null;
  return html`<a class="pool-card" href="${boot.base}/${c.slug}">
    <div class="pc-top">${statusChip(c.status, c.isDemo)}<h3>${c.title}</h3>${c.subtitle ? html`<div class="small" style="opacity:.75">${c.subtitle}</div>` : ''}</div>
    <div class="pc-body">
      ${g && c.gameCount === 1 ? html`<div class="row" style="gap:.5rem">${teamBadge(g.away)}<b>${g.away.short || g.away.name}</b><span class="muted">@</span><b>${g.home.short || g.home.name}</b>${teamBadge(g.home)}</div>
        <div class="small muted">${g.state === 'pre' ? gameStateLabel(g) : html`<b>${g.awayScore}–${g.homeScore}</b> · ${gameStateLabel(g)}`}</div>`
        : c.gameCount > 1 ? html`<div class="small"><b>${c.gameCount} games</b> · Pick'em</div>` : ''}
      ${pct != null ? html`<div class="bar" aria-label="${pct}% sold"><i style="width:${pct}%"></i></div><div class="small muted">${c.sold} of ${c.total} squares taken · ${money(c.priceCents)} each</div>`
        : html`<div class="small muted">${c.sold} entr${c.sold === 1 ? 'y' : 'ies'} · ${money(c.priceCents)} each</div>`}
      <span class="btn btn-primary btn-block pc-cta">${c.status === 'open' ? (c.type === 'squares' ? 'Pick your squares' : 'Make your picks') : 'View board'}</span>
    </div>
  </a>`;
}

async function init() {
  await loadMe().catch(() => {});
  const data = await api(`/t/${boot.tenant.slug}`);
  const open = data.contests.filter((c) => c.status === 'open');
  const other = data.contests.filter((c) => c.status !== 'open');
  app.innerHTML = String(html`
    ${siteHeader(data.tenant, { title: 'Football Pools', actions: data.isAdmin ? html`<a class="btn btn-sm" href="${boot.base}/admin">⚙ <span>Admin</span></a>` : html`<a class="btn btn-sm" href="${boot.base}/login">Organizer login</a>` })}
    <main id="main" class="home-wrap">
      ${!data.contests.length ? html`<div class="empty"><div class="big">🏈</div><h2>No pools yet</h2><p>Check back soon — the organizers are setting things up.</p></div>` : ''}
      ${open.length ? html`<h2 style="text-transform:uppercase">Open now</h2><div class="pool-cards">${open.map(card)}</div>` : ''}
      ${other.length ? html`<h2 style="text-transform:uppercase;margin-top:2rem">${open.length ? 'More pools' : 'Pools'}</h2><div class="pool-cards">${other.map(card)}</div>` : ''}
    </main>
    <footer class="site-footer">${data.tenant.name} · Powered by <a href="${boot.apex}">TeamPoolHub</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></footer>`);
}
init().catch((err) => { app.innerHTML = String(html`<main class="error-wrap"><div class="error-card"><h1>${err.message}</h1></div></main>`); });
