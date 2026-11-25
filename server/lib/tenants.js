import { v, parseJson, badRequest } from './util.js';

export const HEADING_FONTS = ['Oswald', 'Bebas Neue', 'Anton', 'Teko', 'Barlow Condensed', 'Saira Condensed', 'Graduate', 'Russo One', 'Archivo Black', 'Big Shoulders Display'];
export const BODY_FONTS = ['Inter', 'Roboto', 'Open Sans', 'Barlow', 'Source Sans 3', 'Lato', 'Nunito Sans', 'Montserrat', 'Work Sans'];

export const DEFAULT_BRANDING = {
  primary: '#E11D2E',
  dark: '#111111',
  charcoal: '#30363B',
  accent: '#FACC15',
  background: '#F3F4F6',
  selected: '#DC2626',
  heading_font: 'Oswald',
  body_font: 'Inter',
  logo: null,
  logo_alt: '',
  hero_style: 'dark',
};

export const PRESETS = [
  { name: 'Cardinal', primary: '#FF001B', dark: '#111111', charcoal: '#30363B', accent: '#FACC15' },
  { name: 'Royal', primary: '#1D4ED8', dark: '#0B1530', charcoal: '#1E293B', accent: '#FBBF24' },
  { name: 'Forest', primary: '#15803D', dark: '#0C1F14', charcoal: '#1F2E25', accent: '#FDE047' },
  { name: 'Purple Reign', primary: '#7C3AED', dark: '#160B2E', charcoal: '#2A1F45', accent: '#F59E0B' },
  { name: 'Orange Crush', primary: '#F97316', dark: '#111827', charcoal: '#1F2937', accent: '#38BDF8' },
  { name: 'Navy & Gold', primary: '#B8860B', dark: '#0A1A33', charcoal: '#172A46', accent: '#E5C76B' },
  { name: 'Teal Wave', primary: '#0D9488', dark: '#042F2E', charcoal: '#134E4A', accent: '#FB923C' },
  { name: 'Maroon', primary: '#9F1239', dark: '#1C0A10', charcoal: '#3B1D27', accent: '#FCD34D' },
];

export function brandingOf(tenant) {
  return { ...DEFAULT_BRANDING, ...parseJson(tenant?.branding) };
}

export function normalizeBranding(patch, current) {
  const b = { ...current, ...(patch || {}) };
  const out = {
    primary: v.color(b.primary, 'Primary color', DEFAULT_BRANDING.primary),
    dark: v.color(b.dark, 'Header color', DEFAULT_BRANDING.dark),
    charcoal: v.color(b.charcoal, 'Secondary color', DEFAULT_BRANDING.charcoal),
    accent: v.color(b.accent, 'Accent color', DEFAULT_BRANDING.accent),
    background: v.color(b.background, 'Background color', DEFAULT_BRANDING.background),
    selected: v.color(b.selected, 'Selected square color', DEFAULT_BRANDING.selected),
    heading_font: b.heading_font,
    body_font: b.body_font,
    logo: current.logo,
    logo_alt: v.str(b.logo_alt, 'Logo alt text', { max: 120 }),
    hero_style: v.oneOf(b.hero_style || 'dark', 'Header style', ['dark', 'brand', 'light']),
  };
  if (!HEADING_FONTS.includes(out.heading_font)) throw badRequest('Choose a heading font from the list');
  if (!BODY_FONTS.includes(out.body_font)) throw badRequest('Choose a body font from the list');
  if (patch && 'logo' in patch && patch.logo === null) out.logo = null;
  return out;
}

export function publicTenant(t) {
  return { slug: t.slug, name: t.name, tagline: t.tagline, branding: brandingOf(t) };
}

/** WCAG relative luminance → pick black or white text for a background. */
export function inkFor(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const L = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  return L > 0.4 ? '#111111' : '#FFFFFF';
}

export function fontsHref(b) {
  const fam = (f, w) => `family=${encodeURIComponent(f).replace(/%20/g, '+')}:wght@${w}`;
  const heads = new Set([b.heading_font, 'Oswald']);
  const parts = [...heads].map((f) => (['Bebas Neue', 'Anton', 'Graduate', 'Russo One', 'Archivo Black'].includes(f) ? `family=${encodeURIComponent(f).replace(/%20/g, '+')}` : fam(f, '500;600;700')));
  parts.push(fam(b.body_font, '400;500;600;700'));
  return `https://fonts.googleapis.com/css2?${parts.join('&')}&display=swap`;
}

export function cssVars(b) {
  return `:root{--brand:${b.primary};--brand-ink:${inkFor(b.primary)};--dark:${b.dark};--dark-ink:${inkFor(b.dark)};--charcoal:${b.charcoal};--accent:${b.accent};--bg:${b.background};--sq-selected:${b.selected};--font-head:'${b.heading_font}',Oswald,'Arial Narrow',sans-serif;--font-body:'${b.body_font}',Inter,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}`;
}
