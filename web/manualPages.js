// web/manualPages.js — Loads docs/manual/*/*.md once at boot into memory (no runtime disk writes),
// splits each bilingual file into AR / EN views, and renders plain Markdown to safe escaped HTML.
"use strict";

const fs = require("fs");
const path = require("path");
const { html, raw } = require("./html");

const MANUAL_DIR = path.join(__dirname, "..", "docs", "manual");

// Friendly sidebar labels per manual slug: [ar, en] (no file paths shown in UI).
const LABELS = {
  "today-follow-ups": ["اليوم والمتابعات", "Today & follow-ups"],
  "to-review": ["رسايل واتساب", "WhatsApp messages"],
  "client-shortlist": ["ترشيح وحدات للعميل", "Client shortlist"],
  "owner-confirm": ["تأكيد المالك", "Owner confirmation"],
  "add-edit-unit": ["إضافة وتعديل وحدة", "Add or edit a unit"],
  "search-units": ["البحث والفلاتر", "Search & filters"],
  "manage-leads": ["الليدز والمتابعة", "Leads & pipeline"],
  "facebook-leads": ["ليدز فيسبوك وإنستجرام", "Facebook & Instagram leads"],
  "appointments": ["المعاينات والمواعيد", "Showings & calendar"],
  "portal-enquiries": ["استفسارات البوابات", "Portal enquiries"],
  "client-requests": ["طلبات الليدز", "Client requests"],
  "manage-leases": ["عقود الإيجار", "Rental leases"],
  "work-cold-calls": ["قوائم المكالمات", "Cold calls"],
  "record-deal": ["الصفقات", "Deals"],
  "track-commissions": ["العمولات", "Commissions"],
  "manage-owners": ["المُلّاك", "Owners"],
  "browse-catalogue": ["المشاريع والكتالوج", "Catalogue & projects"],
  "payment-plans": ["أنظمة وعروض السداد", "Payment plans & offers"],
  "prepare-ad": ["الإعلانات", "Ads & branding"],
  "import-excel-and-chat": ["تحميل إكسيل وواتساب", "Excel & chat import"],
  "manage-team": ["الفريق والقواعد", "Team & lead rules"],
  "use-map": ["الخريطة", "Map"],
  "alerts-inbox": ["صندوق التنبيهات", "Alerts inbox"],
  "manage-settings": ["الإعدادات", "Settings"],
};

const ORDER = Object.keys(LABELS);

function parseFrontMatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return { meta, body: m[2] };
}

function splitLangs(body) {
  const parts = body.split(/\r?\n---+\r?\n/);
  return {
    ar: (parts[0] || "").trim(),
    en: (parts[1] || parts[0] || "").trim(),
  };
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function resolveImageUrl(src, assets) {
  const file = path.posix.basename(src);
  // 1. Check docs/manual/_assets/<file> served under guide/manual/<file>
  if (assets?.files?.[`guide/manual/${file}`]) return assets.url(`guide/manual/${file}`);
  // 2. Check existing guide/<file>
  if (assets?.files?.[`guide/${file}`]) return assets.url(`guide/${file}`);
  return null;
}

function renderMarkdown(md, assets) {
  const lines = String(md || "").split(/\r?\n/);
  const out = [];
  let inList = null;

  const closeList = () => {
    if (inList) {
      out.push(`</${inList}>`);
      inList = null;
    }
  };

  const inline = (text) =>
    esc(text)
      .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) => {
        const url = resolveImageUrl(src, assets);
        if (!url) return "";
        return `<figure class="manual-shot"><img src="${esc(url)}" alt="${alt}" loading="lazy" /></figure>`;
      })
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      closeList();
      const lvl = h[1].length;
      out.push(`<h${lvl}>${inline(h[2])}</h${lvl}>`);
      continue;
    }
    const ol = line.match(/^\d+\.\s+(.*)$/);
    if (ol) {
      if (inList !== "ol") {
        closeList();
        out.push(`<ol class="manual-steps">`);
        inList = "ol";
      }
      out.push(`<li>${inline(ol[1])}</li>`);
      continue;
    }
    const ul = line.match(/^[-*]\s+(.*)$/);
    if (ul) {
      if (inList !== "ul") {
        closeList();
        out.push(`<ul class="manual-list">`);
        inList = "ul";
      }
      out.push(`<li>${inline(ul[1])}</li>`);
      continue;
    }
    // Standalone image line attaches visually to the previous list item or card
    if (line.startsWith("![")) {
      const rendered = inline(line);
      if (rendered) {
        if (inList && out.length) {
          out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, `${rendered}</li>`);
        } else {
          out.push(rendered);
        }
      }
      continue;
    }
    // Short video line referencing missing .gif — skip cleanly if asset doesn't exist
    if ((line.startsWith("▶️") || line.startsWith("▶")) && line.includes(".gif")) {
      const rendered = inline(line);
      if (!rendered.includes("<img")) continue;
    }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  return raw(out.join("\n"));
}

function loadManualPages() {
  if (!fs.existsSync(MANUAL_DIR)) return [];
  const pages = [];
  for (const dir of fs.readdirSync(MANUAL_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name === "_assets") continue;
    const sub = path.join(MANUAL_DIR, dir.name);
    for (const file of fs.readdirSync(sub, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".md")) continue;
      const slug = file.name.replace(/\.md$/, "");
      const text = fs.readFileSync(path.join(sub, file.name), "utf8");
      const { meta, body } = parseFrontMatter(text);
      const langs = splitLangs(body);
      const pair = LABELS[slug] || [meta.title_ar || slug, meta.title_en || slug];
      pages.push({
        slug,
        section: meta.section || dir.name,
        label_ar: pair[0],
        label_en: pair[1],
        title_ar: meta.title_ar || pair[0],
        title_en: meta.title_en || pair[1],
        ar: langs.ar,
        en: langs.en,
      });
    }
  }
  pages.sort((a, b) => {
    const ia = ORDER.indexOf(a.slug);
    const ib = ORDER.indexOf(b.slug);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });
  return pages;
}

const PAGES = loadManualPages();
const BY_SLUG = new Map(PAGES.map((p) => [p.slug, p]));

// A block between <!-- if:name --> and <!-- endif --> shows only while that switch is on.
const applyFlags = (text, flags) => text.replace(/<!-- if:(\w+) -->\r?\n([\s\S]*?)<!-- endif -->\r?\n?/g, (_, name, block) => (flags[name] ? block : ""));

function manualArticle(slug, lang, assets, flags = {}) {
  const p = BY_SLUG.get(slug);
  if (!p) return null;
  const body = applyFlags(lang === "en" ? p.en : p.ar, flags);
  return html`<article class="manual-article">${renderMarkdown(body, assets)}</article>`;
}

module.exports = { PAGES, BY_SLUG, manualArticle, LABELS };
