// Email link redirect: confirms a real browser followed the link, then continues.
const a = document.getElementById('go');
if (a) {
  const go = () => location.replace(a.href);
  fetch(a.dataset.confirm, { method: 'POST', keepalive: true, credentials: 'omit' }).catch(() => {}).finally(go);
  setTimeout(go, 800);
}
