// Small, dismissible cookie / privacy notice shown once per browser.
const KEY = 'tph_consent_v1';

function show() {
  try { if (localStorage.getItem(KEY)) return; } catch { return; }
  const bar = document.createElement('div');
  bar.className = 'consent-bar no-print';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Cookie notice');
  bar.innerHTML = `<p>We use cookies and similar storage to keep you signed in, remember your entries and keep the site secure. By using this site you agree to our <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>.</p>
    <button type="button" class="btn btn-sm btn-primary">Got it</button>`;
  bar.querySelector('button').addEventListener('click', () => {
    try { localStorage.setItem(KEY, new Date().toISOString()); } catch { /* private mode */ }
    bar.remove();
  });
  document.body.appendChild(bar);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show);
else show();
