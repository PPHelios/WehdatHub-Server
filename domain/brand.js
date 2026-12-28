// domain/brand.js — WehdatHub's own brand in one place (phase 2 step 3): colours, logo and names. The website, the Mini
// App, the landing page (CSS tokens through web/assets.js brand.css), the PWA manifest and the default colours of a
// new agency's flyers all read it, so a new logo or palette drops in here only.
"use strict";

const Tokens = require("./designTokens");

const BRAND = Object.freeze({
  name: "Wehdat Hub",
  colors: Object.freeze({ brand: Tokens.COLORS.light.brand, accent: Tokens.COLORS.light.accent, ink: Tokens.COLORS.light.ink, bg: Tokens.COLORS.light.bg }),
  // Under web/static/ (served at /app/static/).
  logo: "icons/icon.svg",
  social: Object.freeze([
    Object.freeze({ name: "Facebook", url: "https://www.facebook.com/profile.php?id=61597657786057" }),
    Object.freeze({ name: "Instagram", url: "https://www.instagram.com/wehdat_hub/" }),
    Object.freeze({ name: "LinkedIn", url: "https://www.linkedin.com/company/147010268/" }),
    Object.freeze({ name: "YouTube", url: "https://www.youtube.com/@wehdatHub" }),
    Object.freeze({ name: "TikTok", url: "https://www.tiktok.com/@wehdathub" })
  ])
});

/** The CSS custom properties every page starts from, light and dark (domain/designTokens.js; app.css never names a colour). */
function cssTokens() {
  return Tokens.cssVars();
}

module.exports = { BRAND, cssTokens };
