// State shared across admin modules (kept separate from the entry module to avoid duplicate instances).
import { $, boot } from '../core.js';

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
/** Replace #view with a clean node so delegated listeners from the previous page don't pile up. */
export function freshView() {
  const old = view();
  const el = old.cloneNode(false);
  old.replaceWith(el);
  return el;
}
