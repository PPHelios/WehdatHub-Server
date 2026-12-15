// domain/designTokens.js — The one set of colours and shapes for the website and the app (plan part 2, section 8).
// Deep green leads in both modes, with blue as the companion.
// The website gets these as CSS variables (web/assets.js, brand.css); the app carries the same values in
// packages/shared/src/tokens.ts (a test there compares the two when the repos sit side by side).
// Every "on" colour is the text or icon colour that is readable on its fill: tests/unit/design-tokens.test.js checks the
// contrast of every pair in both modes, so a colour that is hard to read cannot be added by mistake.
"use strict";

const COLORS = Object.freeze({
  light: Object.freeze({
    brand: "#0f3f34", "brand-hi": "#1a5647", "brand-strong": "#082921", "brand-weak": "#285d50", "on-brand": "#ffffff", "brand-ink": "#082d25", "brand-soft": "#ebf5f3", "required-field": "#0f3f340a", "brand-line": "#b7ded5",
    // Companion colour (Royal Dark Blue): secondary strong actions, links, status highlights.
    accent: "#122b4f", "on-accent": "#ffffff", "accent-ink": "#122b4f", "accent-soft": "#e6eef9",
    ink: "#0d182b", bg: "#eef3f1", card: "#ffffff", "card-sub": "#f5f8f6", soft: "#ecf0f6", field: "#ffffff", muted: "#4c596f", line: "#dce5e1", "line-strong": "#c2cce0",
    ok: "#0f766e", "on-ok": "#ffffff", "ok-ink": "#082d25", "ok-soft": "#ebf5f3", "ok-line": "#b7ded5",
    warn: "#b04f08", "on-warn": "#ffffff", "warn-soft": "#fef3c7", "warn-ink": "#92400e",
    bad: "#a62319", "on-bad": "#ffffff", "bad-ink": "#8a1c14", "bad-soft": "#fbece9",
    // A dark surface that stays dark in both modes (toasts) and a neutral fill (idle, sold out).
    inverse: "#0d182b", "on-inverse": "#f8fafc", neutral: "#566073", "on-neutral": "#ffffff"
  }),
  dark: Object.freeze({
    brand: "#0f3f34", "brand-hi": "#1a5647", "brand-strong": "#082921", "brand-weak": "#285d50", "on-brand": "#ffffff", "brand-ink": "#6ee7b7", "brand-soft": "#13352c", "required-field": "#34d39914", "brand-line": "#1d584c",
    // Companion colour (Lifted Cobalt Blue).
    accent: "#4b83d4", "on-accent": "#08101e", "accent-ink": "#c6dcfa", "accent-soft": "#162a4a",
    ink: "#f8fafc", bg: "#060908", card: "#131a16", "card-sub": "#1a241f", soft: "#182742", field: "#15233b", muted: "#9db0ca", line: "#28342f", "line-strong": "#344b73",
    ok: "#10b981", "on-ok": "#06260f", "ok-ink": "#6ee7b7", "ok-soft": "#13352c", "ok-line": "#1d584c",
    warn: "#f59e0b", "on-warn": "#08101e", "warn-soft": "#2a1f0b", "warn-ink": "#fcd34d",
    bad: "#e87166", "on-bad": "#170a08", "bad-ink": "#f7b7ae", "bad-soft": "#361918",
    inverse: "#f8fafc", "on-inverse": "#09111f", neutral: "#566073", "on-neutral": "#ffffff"
  })
});

/**
 * Named colours for the website's charts, stages, hero panels and outside brands (WhatsApp). The CSS reads them as
 * --c-<name>; nothing in a stylesheet or a page carries its own colour value. Dark lists only what changes.
 */
const PALETTE_LIGHT = Object.freeze({
  white: "#ffffff", black: "#000000", grey: "#7f7f7f", shade: "#0b1320", "shade-green": "#12302a", "qr-ink": "#444444",
  "mint-ink": "#08735d", "wash-1": "#dcf4ec", "wash-2": "#f8faf9", "wash-3": "#e4f1f3", "action-1": "#087b62", "action-2": "#096e61",
  "hero-1": "#091322", "hero-2": "#132a4e", "hero-3": "#1a3966", "on-hero": "#f8fafc", "hero-muted": "#c7d7ee", "hero-card": "#111c30",
  whatsapp: "#25d366", "whatsapp-hi": "#1ebe5a", "on-whatsapp": "#06260f", rent: "#1d63dc", "toast-link": "#fcd34d",
  "sev-high-soft": "#fde2e1", "sev-high-ink": "#9b1c1c", "sev-med-soft": "#fdf0d2", "sev-med-ink": "#8a5a00",
  "chart-1": "#0d9488", "chart-2": "#d97706", "chart-3": "#2563eb", "chart-4": "#a16207",
  "mint-chart-1": "#138975", "mint-chart-2": "#8270d8", "mint-chart-3": "#d89c40", "mint-chart-4": "#407fc1",
  "stage-new": "#659ac1", "stage-contacted": "#408497", "stage-interested": "#268370", "stage-viewing": "#766ba9",
  "stage-negotiation": "#b28237", "stage-lost": "#b7675d", "stage-future": "#86a4a2", "stage-junk": "#97a19b",
  trend: "#168364", prior: "#b38739", "trend-2": "#8568ca", "trend-3": "#ba8323", "trend-4": "#447ec4",
  "dash-bg": "#f5f5f1", "agenda-ok-soft": "#eeeafe", "agenda-ok-ink": "#7057b1"
});
const PALETTE = Object.freeze({
  light: PALETTE_LIGHT,
  dark: Object.freeze({ ...PALETTE_LIGHT, "chart-3": "#3b82f6", "chart-4": "#ca8a04", trend: "#5ed6ad", prior: "#deb260" })
});

/**
 * One type scale for every page (rem, so the page grows with the reader's font setting). Fixed steps for text,
 * fluid steps for headline numbers. The CSS reads them as --t-<name>.
 */
const TYPE = Object.freeze({
  micro: "0.6875rem", caption: "0.75rem", sm: "0.8125rem", "body-sm": "0.875rem", "body-ui": "0.9375rem", body: "1rem",
  h: "1.0625rem", heading: "1.125rem", lead: "1.25rem", title: "1.375rem", headline: "1.5rem", display: "1.75rem", jumbo: "2rem",
  kpi: "clamp(1.375rem, 1.1rem + 1.2vw, 1.75rem)", "kpi-lg": "clamp(1.4375rem, 2.1vw, 2rem)",
  "fluid-h": "clamp(1.05rem, 1.4vw, 1.25rem)", "fluid-title": "clamp(1.25rem, 2vw, 1.6rem)", "fluid-display": "clamp(1.3rem, 2.4vw, 1.8rem)",
  hero: "clamp(1.65rem, 3vw, 2.25rem)", "hero-lg": "clamp(1.85rem, 3.8vw, 2.75rem)"
});

/** Corners and heights shared by every button and field. Buttons come in three sizes with the same corners. */
const SHAPE = Object.freeze({ radius: 20, "radius-btn": 14, "radius-field": 16, "btn-sm": 44, "btn-md": 48, "btn-lg": 56, "form-max": 640, "form-wide": 940 });

/**
 * Pairs that must be readable: [text, surface, least contrast]. 4.5 is the level for normal text, 3 for large text,
 * icons and the edge of a control (WCAG 2.1 AA).
 */
const PAIRS = Object.freeze([
  ["ink", "bg", 4.5], ["ink", "card", 4.5], ["ink", "soft", 4.5], ["ink", "field", 4.5],
  ["muted", "bg", 4.5], ["muted", "card", 4.5], ["muted", "soft", 4.5],
  ["brand-ink", "bg", 4.5], ["brand-ink", "card", 4.5], ["brand-ink", "soft", 4.5], ["brand-ink", "brand-soft", 4.5],
  ["on-brand", "brand", 4.5], ["on-brand", "brand-hi", 4.5], ["on-brand", "brand-strong", 4.5], ["on-brand", "brand-weak", 4.5],
  ["on-accent", "accent", 4.5], ["accent-ink", "accent-soft", 4.5], ["accent", "card", 3],
  ["on-ok", "ok", 4.5], ["ok-ink", "ok-soft", 4.5], ["ok", "card", 4.5], ["ok", "bg", 4.5],
  ["on-warn", "warn", 4.5], ["ink", "warn-soft", 4.5], ["warn-ink", "warn-soft", 4.5], ["warn", "card", 4.5], ["warn", "bg", 4.5],
  ["on-bad", "bad", 4.5], ["bad-ink", "bad-soft", 4.5], ["bad", "card", 4.5], ["bad", "bg", 4.5],
  ["on-inverse", "inverse", 4.5], ["on-neutral", "neutral", 4.5]
]);

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG contrast ratio of two #rrggbb colours (1 to 21). */
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Every pair that is below its level, per mode: [] when all are readable. */
function unreadable(colors = COLORS) {
  const out = [];
  for (const mode of Object.keys(colors)) {
    for (const [text, surface, min] of PAIRS) {
      const ratio = contrast(colors[mode][text], colors[mode][surface]);
      if (ratio < min) out.push({ mode, text, surface, ratio: Math.round(ratio * 100) / 100, min });
    }
  }
  return out;
}

const vars = (set) => Object.entries(set).map(([k, v]) => `--${k}: ${v};`).join(" ");

/** The CSS variables for both modes: light by default, dark when the phone asks for it or the person chose it. */
function cssVars(colors = COLORS, shape = SHAPE, palette = PALETTE, type = TYPE) {
  const sizes = Object.entries(shape).map(([k, v]) => `--${k}: ${v}px;`).join(" ");
  const pal = (set) => Object.entries(set).map(([k, v]) => `--c-${k}: ${v};`).join(" ");
  const fonts = Object.entries(type).map(([k, v]) => `--t-${k}: ${v};`).join(" ");
  const brandGradient = "linear-gradient(145deg, var(--brand-hi) 0%, var(--brand) 60%, var(--brand-strong) 100%)";
  const lightSoftGradient = "linear-gradient(145deg, #34d39908 0%, #1a564710 100%)";
  const darkSoftGradient = "linear-gradient(145deg, #34d3991c 0%, #34d3990d 100%)";
  return [
    "/* Generated from domain/designTokens.js */",
    `:root { ${vars(colors.light)} ${pal(palette.light)} ${sizes} ${fonts} --brand-grad: ${brandGradient}; --brand-soft-grad: ${lightSoftGradient}; color-scheme: light; }`,
    `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${vars(colors.dark)} ${pal(palette.dark)} --brand-soft-grad: ${darkSoftGradient}; color-scheme: dark; } }`,
    `:root[data-theme="dark"] { ${vars(colors.dark)} ${pal(palette.dark)} --brand-soft-grad: ${darkSoftGradient}; color-scheme: dark; }`,
    ""
  ].join("\n");
}

module.exports = { COLORS, PALETTE, TYPE, SHAPE, PAIRS, contrast, unreadable, cssVars };
