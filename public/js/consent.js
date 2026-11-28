// Cookie / privacy notice: shown once per browser across the main site and every team subdomain.
const KEY = 'tph_notice';

function seen() {
  if (document.cookie.split('; ').some((c) => c.startsWith(`${KEY}=`))) return true;
  try { return Boolean(localStorage.getItem('tph_consent_v1')); } catch { return false; }
}

function remember() {
  let base = '';
  try { base = JSON.parse(document.getElementById('boot')?.textContent || '{}').baseDomain || ''; } catch { /* no boot data */ }
  if (!base || !location.hostname.endsWith(base)) base = location.hostname;
  const domain = base.includes('.') ? `; Domain=.${base}` : '';
  document.cookie = `${KEY}=1; Max-Age=63072000; Path=/; SameSite=Lax${domain}${location.protocol === 'https:' ? '; Secure' : ''}`;
}

function show() {
  if (seen()) return;
  remember();
  const bar = document.createElement('div');
  bar.className = 'consent-bar no-print';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Cookie notice');
  bar.innerHTML = `<p>We use cookies and similar storage to keep you signed in, remember your entries and keep the site secure. By using this site you agree to our <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>.</p>
    <button type="button" class="btn btn-sm btn-primary">Got it</button>`;
  const pad = document.body.style.paddingBottom;
  bar.querySelector('button').addEventListener('click', () => {
    bar.remove();
    document.body.style.paddingBottom = pad;
  });
  document.body.appendChild(bar);
  document.body.style.paddingBottom = `${bar.offsetHeight}px`;
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show);
else show();
