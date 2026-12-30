// services/imports/excel.js — part of services/imports.js (moved unchanged; use services/imports.js from outside).
"use strict";
const { roomsOf } = require("../../domain/fieldRules");

const Store = require("../../lib/listingStore");
const Edits = require("../../lib/edits");
const Authz = require("../../lib/authz");
const Rules = require("../../domain/fieldRules");
const Describe = require("../../domain/describe");
const SheetImport = require("../../domain/sheetImport");
const Mixed = require("../../domain/sheetMixed");
const SheetGrid = require("../../lib/sheetGrid");
const Dup = require("../../domain/unitDuplicate");
const { normalizeCode } = require("../../domain/searchQuery");
const { normalizeSearch } = require("../../domain/searchText");
const Vis = require("../../lib/visibility");
const { pick, STATUS, reasonOf, appliedRows, rowSet } = require("./shared");
const { quoted, composeRow, dropEchoes, describeChanges, keepAppText } = require("./text");
const { loadImport } = require("./store");

/** Whether a resolved place is the unit's own compound (same place id, or same name under another spelling). */
const sameCompoundAs = (resolved, existing) =>
  Boolean(resolved) && ((Boolean(resolved.place_id) && resolved.place_id === existing.place_id) || (Boolean(resolved.compound) && compoundKey(resolved.compound) === compoundKey(existing.compound)));

/** The price a batch "long" or "first" choice gives a cell (the long choice also takes the next non-daily price). */
const pickPriceFor = (raw, choice) => Mixed.pickPrice(raw, choice === "long" ? "long_or_next" : choice);

const stripLine = (t) => String(t || "").replace(/^``\s*·\s*/, "");

// The sheet cell that fixes each thing the rules ask for, so the edit form offers exactly what is missing.
const NEEDS = { listing_type: "listing_type", property_type: "property_type", location: "compound", area_value: "area_value", bua: "area_value", bedrooms: "bedrooms", monthly_rent: "price_value", price_value: "price_value", resale_two_of_three: "price_value", installments_question: "down_payment_value", primary_plan: "price_value" };

const needsOf = (blockers) => [...new Set(blockers.map((b) => NEEDS[b.field]).filter(Boolean))];
const ERROR_NEEDS = { code: "code", property_type: "property_type", price_value: "price_value", currency: "price_value", area_value: "area_value" };

const NOTE = {
  statusKept: (status, lang) => {
    const label = pick(STATUS[status], lang) || status;
    return lang === "en" ? `Status kept as ${label} in the app; the sheet's status was not applied` : `الحالة اتسابت ${label} زي ما هي في التطبيق، والحالة اللي في الشيت متطبقتش`;
  },
  compound: (raw, to, lang) => (lang === "en" ? `Compound "${raw}" matched to your existing "${to}"` : `الكمبوند "${raw}" اتربط بـ "${to}" الموجود عندك`),
  phone: (lang) => (lang === "en" ? "Owner phone does not look like a valid number (foreign numbers need the country code)" : "تليفون المالك مش شكل رقم صحيح (الرقم الأجنبي لازم يبدأ بكود الدولة)"),
  dollar: (usd, lang) => (lang === "en" ? `Priced in dollars: saved as $${usd}, not converted` : `السعر بالدولار: اتسجل ${usd}$ من غير تحويل`),
  euro: (eur, lang) => (lang === "en" ? `Priced in euros: saved as €${eur}, not converted` : `السعر باليورو: اتسجل ${eur}€ من غير تحويل`),
  compoundUnknown: (name, near, lang) => (lang === "en"
    ? `Compound "${name}" is not on the list.${near.length ? ` Did you mean: ${near.join(", ")}?` : ""} Open Edit to pick it from the list, or save it as a new compound.`
    : `الكمبوند "${name}" مش في القائمة.${near.length ? ` قصدك: ${near.join("، ")}؟` : ""} افتح تعديل واختاره من القائمة، أو احفظه ككمبوند جديد.`),
  dupDb: (code, lang) => (lang === "en" ? `Looks like your existing unit ${code}` : `شكلها نفس وحدتك ${code}`),
  dupRow: (row, lang) => (lang === "en" ? `Looks like row ${row} in this sheet` : `شكلها نفس الصف ${row} في الشيت`),
  codeMade: (lang) => (lang === "en" ? "No code in the sheet: numbered in the sheet's own pattern" : "مفيش كود في الشيت: اتعمل بنفس نمط أكواد الشيت"),
  codePattern: (lang) => (lang === "en" ? "Code does not follow the sheet's pattern" : "الكود مش على نمط أكواد الشيت"),
  fromText: (keys, lang) => (lang === "en" ? "Read from text: " : "اتقرا من النص: ") + keys.map((k) => TEXT_LABEL[k][lang === "en" ? 1 : 0]).join(lang === "en" ? ", " : "، ")
};

// Fields the text reader may fill, their words for the note, and cells that never hold free text (a code or phone is its own value).
const TEXT_LABEL = {
  price_value: ["السعر", "price"], area_value: ["المساحة", "area"], property_type: ["النوع", "type"], owner_phone: ["تليفون المالك", "owner phone"],
  bedrooms: ["الغرف", "rooms"], bathrooms: ["الحمامات", "baths"], compound: ["الكمبوند", "compound"], listing_type: ["بيع أو إيجار", "sale or rent"], land_area: ["الأرض", "land"]
};

const TEXT_FIELDS = Object.keys(TEXT_LABEL);
const TEXT_SKIP = ["code", "owner_phone", "unit_no", "floor", "delivery", "bedrooms", "bathrooms", "installment_years"];

// "UPtown cairo" and "UPtown" are the same compound: the city word at the end is not part of the name.
const compoundKey = (v) => normalizeSearch(v).replace(/\s+(cairo|new cairo|القاهره|القاهرة|مصر|egypt)$/, "").trim();

/** Known compounds of the agency by key → the spelling already used. */
async function knownCompounds(pool, agencyId) {
  const { rows } = await pool.query("SELECT compound, COUNT(*) AS n FROM listings WHERE " + Vis.units("listings") + " AND agency_id = $1 AND compound IS NOT NULL GROUP BY compound ORDER BY n DESC", [agencyId]);
  const map = new Map();
  for (const r of rows) if (!map.has(compoundKey(r.compound))) map.set(compoundKey(r.compound), r.compound);
  return map;
}

/**
 * Rows with no code in a tab whose own codes follow a pattern ("NH-9", "VR12") get the next number in that pattern, past
 * the sheet's highest and the agency's highest with the same letters, so a made-up code never lands on an existing unit.
 * Codes in that tab that break the pattern are marked. The marks stay on the stored rows, so later edits keep them.
 */
/** The code prefix comes from the sheet, so it is never used as a pattern or LIKE text as it is (audit 2026-11-06). */
const escapeRegex = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const escapeLike = (v) => String(v).replace(/[\\%_]/g, "\\$&");

async function applyCodePatterns(pool, agencyId, sheet) {
  const next = new Map(); // prefix → last number used
  for (const t of sheet.tabs || []) {
    const pat = t.code_pattern;
    if (!pat) continue;
    const rows = sheet.rows.filter((r) => r.tab === t.name);
    const key = pat.prefix;
    if (!next.has(key)) {
      const { rows: have } = await pool.query("SELECT code_norm FROM listings WHERE " + Vis.units("listings") + " AND agency_id = $1 AND code_norm LIKE $2", [agencyId, escapeLike(key) + "%"]);
      const top = have.reduce((m, h) => {
        const x = new RegExp("^" + escapeRegex(key) + "[-_ ]?(\\d+)$", "i").exec(h.code_norm || "");
        return x ? Math.max(m, Number(x[1])) : m;
      }, 0);
      next.set(key, Math.max(top, 0));
    }
    next.set(key, Math.max(next.get(key), pat.max));
    for (const r of rows) {
      const code = String(r.cells.code ?? "").trim();
      if (code) {
        const m = SheetGrid.codeParts(code);
        if (!m || m[1].toUpperCase() !== key) r.code_odd = true;
        continue;
      }
      const n = next.get(key) + 1;
      next.set(key, n);
      r.cells.code = `${key}${pat.sep}${pat.width ? String(n).padStart(pat.width, "0") : n}`;
      r.code_made = true;
    }
  }
}

/* Remembered choices: what an agency picked on a past upload (type words, which of several prices, status words) is applied
   to the next one. Stored in the agency's settings; one button forgets them. */
const PREF_KEYS = ["types", "price_pick", "status_words"];

async function importPrefs(pool, agencyId) {
  const { rows } = await pool.query("SELECT crm_settings->'import_prefs' AS p FROM agencies WHERE id = $1", [agencyId]);
  return rows[0]?.p && typeof rows[0].p === "object" ? rows[0].p : {};
}

async function savePrefs(pool, agencyId, change) {
  const cur = await importPrefs(pool, agencyId);
  const next = { ...cur, ...change, types: { ...(cur.types || {}), ...(change.types || {}) } };
  for (const k of Object.keys(next)) if (!PREF_KEYS.includes(k)) delete next[k];
  await pool.query("UPDATE agencies SET crm_settings = jsonb_set(coalesce(crm_settings, '{}'::jsonb), '{import_prefs}', $2::jsonb) WHERE id = $1", [agencyId, JSON.stringify(next)]);
}

async function forgetPrefs(pool, agencyId) {
  await pool.query("UPDATE agencies SET crm_settings = coalesce(crm_settings, '{}'::jsonb) - 'import_prefs' WHERE id = $1", [agencyId]);
}

/**
 * Plans an Excel import against the agency's inventory (nothing is written).
 * @param {Object} sheet - lib/sheets.js readInventorySheet output
 * @returns {Promise<{ items, counts }>}
 */
async function planExcel(pool, broker, sheet, { lang = "ar", source = null, seenCodes = [] } = {}) {
  let remembered = null;
  if (sheet.tabs) {
    // Earlier choices are only offered on the review page (pre-selected), never applied without a tap.
    remembered = await importPrefs(pool, broker.agency_id);
    await applyCodePatterns(pool, broker.agency_id, sheet);
  }
  // A cell with several prices takes the long-term or monthly one; a price in dollars is kept in dollars (saved with its
  // currency, like a unit added by voice or text); search converts it.
  let places; // the approved places, loaded once and only if a row needs the text reader
  const parsed = [];
  for (const r0 of sheet.rows) {
    let r = r0;
    const draftOf = (cells) => {
      // An installment plan in the price cell is read whole by the importer (not as one of several prices).
      const price = Mixed.installmentOf(cells.price_value) ? { value: cells.price_value, usd: false } : Mixed.cellPrice(cells.price_value);
      return { price, row: SheetImport.rowToDraft(price.value === cells.price_value ? cells : { ...cells, price_value: price.value }) };
    };
    let { price, row } = draftOf(r.cells);
    // A row still missing something may hold it in a text cell (a whole unit in one cell, two columns pasted into one):
    // the chat text reader fills only what the row leaves empty; a value in its own column always wins.
    // Keys filled by an earlier plan are carried on the row, so the "Read from text" note survives a re-plan.
    let fromText = [...(r0.from_text || [])];
    const lacks = row.errors.length || !row.draft.price_value || !row.draft.area_value || !row.draft.property_type;
    // A missing phone alone only sends a cell to the reader when it holds a long digit run (most sheets have no phone column).
    const lacksPhone = !row.draft.details?.owner_phone;
    const texts = lacks || lacksPhone ? Object.entries(r.cells).filter(([k, v]) => !TEXT_SKIP.includes(k) && typeof v === "string" && /\S\s+\S/.test(v) && /\d/.test(v) && (lacks || /[0-9٠-٩]{10,}/.test(v.replace(/[\s-]/g, "")))) : [];
    if (texts.length) {
      if (places === undefined) places = await require("../chatPlan").loadPlaces(pool).catch(() => null);
      const cells = { ...r.cells };
      for (const [, v] of texts) {
        const got = require("../../domain/chatListing").parsePost(v, places).cells;
        for (const k of TEXT_FIELDS) {
          // A cell that failed to read for its own field (the price cell holding "4 مليون 150م شقة") may be replaced.
          const own = row.errors.includes(k) && ["price_value", "area_value", "property_type"].includes(k);
          if (got[k] && (SheetImport.isEmpty(cells[k]) || (own && !fromText.includes(k)))) {
            cells[k] = got[k];
            fromText.push(k);
          }
        }
      }
      if (fromText.length) {
        // Written back onto the caller's row so the stored plan (and its Edit window) holds the values the text gave.
        // A field the person clears in Edit can be filled from the text again on the next plan.
        r0.cells = cells;
        r0.from_text = fromText;
        r = r0;
        ({ price, row } = draftOf(cells));
      }
    }
    const usd = price.usd ? price.value : null;
    const eur = price.eur ? price.value : null;
    if (usd && row.draft) row.draft.details = { ...(row.draft.details || {}), currency: "USD" };
    if (eur && row.draft) row.draft.details = { ...(row.draft.details || {}), currency: "EUR" };
    // A cell with several prices: the price the rule did not pick is kept in the description, with the one it picked.
    if (!price.usd && !price.eur && price.value !== r.cells.price_value && row.draft) {
      row.draft.details = { ...(row.draft.details || {}), clean_summary: [row.draft.details?.clean_summary, String(r.cells.price_value).trim()].filter(Boolean).join(" · ") };
    }
    parsed.push({ rowNumber: r.rowNumber, tab: r.tab || null, sheetRow: r.sheetRow || null, ...row, cells: r.cells, fromText, dollar: usd ? { usd } : null, euro: eur ? { eur } : null, codeMade: Boolean(r.code_made), codeOdd: Boolean(r.code_odd), hint: SheetImport.statusHint(r.cells) });
  }
  const codes = [...new Set(parsed.map((p) => normalizeCode(p.code)).filter(Boolean))];
  const { rows: found } = await pool.query("SELECT * FROM listings WHERE " + Vis.units("listings") + " AND agency_id = $1 AND code_norm = ANY($2::text[])", [broker.agency_id, codes]);
  const byCode = new Map(found.map((l) => [l.code_norm, l]));
  const known = await knownCompounds(pool, broker.agency_id);
  const seen = new Set(seenCodes);
  // One compound resolve per distinct typed name, shared by the unknown-compound check and the duplicate check.
  const CR = require("../compoundResolve");
  const resolved = new Map();
  const resolveOf = async (typed) => {
    if (!resolved.has(typed)) resolved.set(typed, await CR.resolve(pool, { compound: typed }).catch(() => null));
    return resolved.get(typed);
  };
  // Many rows: the agency's comparable units are read once and compared in memory (Store.duplicateIndex); a few rows (one Edit) keep the narrow query.
  let dupIndex = null;
  const findDup = async (l) => {
    if (parsed.length <= 5) return Store.findDuplicate(pool, broker.agency_id, l);
    if (!dupIndex) dupIndex = await Store.duplicateIndex(pool, broker.agency_id);
    const named = Dup.comparable(l) && l.compound && !l.compound_en ? await resolveOf(String(l.compound).trim()) : null;
    return dupIndex.find(l, named);
  };
  const compoundCheck = new Map(); // compound key → { unknown, near } (one lookup per distinct name)
  const items = [];
  const sheetNew = [];
  // Earlier new rows of this sheet, kept by type and bedrooms (what sameUnit checks first): a 3,000-row sheet compared
  // every row with every earlier one took minutes on the small server. Numbers are checked before the text compare.
  const newByKind = new Map();
  const kindKey = (l) => `${l.listing_type || "sale"}|${roomsOf(l) ?? -1}`;
  const rememberNew = (item) => {
    sheetNew.push(item);
    const k = kindKey(item.fields || {});
    if (!newByKind.has(k)) newByKind.set(k, []);
    newByKind.get(k).push(item);
  };
  const twinOf = (l) => {
    if (!Dup.comparable(l)) return undefined;
    const a = Number(l.area_value);
    const p = Number(l.price_value);
    const nearBy = (x, y) => Math.abs(x - y) <= y * Dup.TOLERANCE;
    return (newByKind.get(kindKey(l)) || []).find((o) => nearBy(a, Number(o.fields.area_value)) && nearBy(p, Number(o.fields.price_value)) && Dup.sameUnit(l, o.fields));
  };
  // Rows that had text but no known column are shown with their reason, never dropped.
  for (const s of sheet.skipped || []) items.push({ row: s.rowNumber, tab: s.tab || null, sheet_row: s.sheetRow || null, code: null, kind: "invalid", reasons: [lang === "en" ? "No value in a known column" : "مفيش قيمة في عمود معروف"], needs: [], notes: [] });

  for (const p of parsed) {
    const code = normalizeCode(p.code);
    const base = { row: p.rowNumber, tab: p.tab, sheet_row: p.sheetRow, code: code || null, notes: [] };
    if (p.dollar) base.notes.push(NOTE.dollar(p.dollar.usd, lang));
    if (p.euro) base.notes.push(NOTE.euro(p.euro.eur, lang));
    if (p.codeMade) base.notes.push(NOTE.codeMade(lang));
    if (p.codeOdd) base.notes.push(NOTE.codePattern(lang));
    if (p.fromText.length) base.notes.push(NOTE.fromText(p.fromText, lang));
    if (p.hint) base.status_hint = p.hint;
    if (p.errors.length) {
      items.push({ ...base, kind: "invalid", reasons: p.errors.map((e) => quoted(e, p.cells, lang)), needs: [...new Set(p.errors.map((e) => ERROR_NEEDS[e]).filter(Boolean))] });
      continue;
    }
    // The template's example rows (code SAMPLE-1, notes "صف تجريبي") are never imported as units.
    if (/^SAMPLE[-_ ]/i.test(String(p.cells.code ?? "").trim()) || String(p.cells.notes ?? "").includes("صف تجريبي")) {
      items.push({ ...base, kind: "invalid", reasons: [lang === "en" ? "Sample row, delete it" : "ده صف تجريبي، امسحه"], needs: [], sample: true });
      continue;
    }
    if (p.draft.compound) {
      const canon = known.get(compoundKey(p.draft.compound));
      if (canon && canon !== p.draft.compound) {
        base.notes.push(NOTE.compound(p.draft.compound, canon, lang));
        p.draft.compound = canon;
      }
    }
    const phone = p.draft.details?.owner_phone;
    if (phone && !require("../../domain/phone").normalizePhone(phone)) base.notes.push(NOTE.phone(lang));
    if (code && seen.has(code)) {
      items.push({ ...base, kind: "invalid", reasons: [lang === "en" ? "Code repeated in the sheet" : "الكود مكرر في الشيت"], needs: ["code"] });
      continue;
    }
    if (code) seen.add(code);
    const existing = code ? byCode.get(code) : null;
    if (existing) {
      if (!Authz.canEdit(broker, existing)) {
        items.push({ ...base, code: existing.code, kind: "forbidden", reasons: [lang === "en" ? "Another broker's unit" : "وحدة بروكر تاني"] });
        continue;
      }
      const asNew = source === "chat" ? Rules.evaluate(composeRow(null, JSON.parse(JSON.stringify(p.draft)), lang), { lang }) : null;
      const ev = Rules.evaluate(composeRow(existing, dropEchoes(existing, p.draft), lang), { lang });
      if (!ev.ok) {
        items.push({ ...base, code: existing.code, kind: "invalid", reasons: ev.blockers.map((b) => reasonOf(b, lang)), needs: needsOf(ev.blockers) });
        continue;
      }
      // A sheet compound that is the unit's own place under another name ("5th square" = "فيفث سكوير") is not a change.
      const typedName = String(ev.listing.compound || "").trim();
      if (typedName && existing.compound && compoundKey(typedName) !== compoundKey(existing.compound)) {
        const r = await resolveOf(typedName);
        if (sameCompoundAs(r, existing)) {
          ev.listing.compound = existing.compound;
          if ("compound_en" in ev.listing) ev.listing.compound_en = existing.compound_en;
        }
      }
      const patch = Edits.diffPatch(existing, ev.listing);
      // A code written in a chat post that belongs to a different unit of the agency: the person chooses (merge or a new code).
      if (asNew?.ok && !Dup.sameProperty(asNew.listing, existing)) {
        items.push({
          ...base,
          code: existing.code,
          kind: "review",
          code_taken: true,
          fields: asNew.listing,
          warnings: asNew.warnings.map((w) => Rules.warningLine(w, lang)),
          existing_line: stripLine(Describe.compactLine({ ...existing }, lang)),
          merge: { listing_id: existing.id, version: existing.version, code: existing.code, patch, before: Object.fromEntries(Object.keys(patch).map((k) => [k, existing[k] === undefined ? null : existing[k]])), changes: describeChanges(existing, patch, lang) }
        });
        continue;
      }
      if (p.status && p.status !== existing.status) patch.status = p.status;
      const before = Object.fromEntries(Object.keys(patch).map((k) => [k, existing[k] === undefined ? null : existing[k]]));
      // A chat post always carries generated text ("WhatsApp · sender · date" notes, its own text as the description): those alone never
      // make an existing unit "changed". The owner phone is only ever read from the post's own text (never the sender's chat phone),
      // so it stays a real change.
      const AUTO = new Set(["details.notes", "details.clean_summary", "details.summary_en"]);
      if (source !== "chat") {
        const kept = keepAppText(existing, patch);
        if (kept) base.notes.push(NOTE.statusKept(kept, lang));
      }
      const changes = describeChanges(existing, patch, lang).filter((c) => source !== "chat" || !AUTO.has(c.field));
      items.push({
        ...base,
        code: existing.code,
        // Only what the broker can see counts; normalization the row did not ask for (e.g. a villa's
        // stored BUA) is not a change.
        kind: changes.length ? "changed" : "unchanged",
        listing_id: existing.id,
        version: existing.version,
        patch,
        before,
        changes
      });
    } else {
      const ev = Rules.evaluate(composeRow(null, p.draft, lang), { lang });
      if (!ev.ok) {
        items.push({ ...base, kind: "invalid", reasons: ev.blockers.map((b) => reasonOf(b, lang)), needs: needsOf(ev.blockers) });
        continue;
      }
      // A new unit needs a valid owner phone (every unit needs an owner contact), whatever the source: held for the Edit window,
      // and said here, so the preview and the apply agree (QA 2026-11-17: a bad phone was listed as New, then not applied).
      const ownerPhone = p.draft.details?.owner_phone;
      const typedPhone = String(ownerPhone ?? p.cells?.owner_phone ?? "").trim();
      // A typed number that is not a mobile is a problem, and so is an empty one: createListing refuses a unit with no owner phone.
      if (!require("../../domain/phone").normalizePhone(ownerPhone)) {
        const typed = typedPhone;
        const reason = typed
          ? lang === "en" ? `Owner phone is not a valid Egyptian mobile: «${typed.slice(0, 40)}»` : `تليفون المالك مش موبايل مصري صحيح: «${typed.slice(0, 40)}»`
          : lang === "en" ? "Owner phone is required" : "تليفون المالك مطلوب";
        items.push({ ...base, kind: "invalid", reasons: [reason], needs: ["owner_phone"] });
        continue;
      }
      if (p.status && p.status !== "active") ev.listing.status = p.status;
      const warnings = ev.warnings.map((w) => Rules.warningLine(w, lang));
      // A compound that is not on the approved list is a warning, never a block: the person can open Edit and pick it from the
      // list (suggestions, chips), or save it as a new compound. The add form asks the same question.
      let unknownCompound = false;
      const typedCompound = String(ev.listing.compound || "").trim();
      if (typedCompound) {
        const key = compoundKey(typedCompound);
        if (!compoundCheck.has(key)) {
          const r = await resolveOf(typedCompound);
          const unknown = Boolean(r && r.compound_state === "needs_fix");
          compoundCheck.set(key, { unknown, near: unknown ? ((await CR.suggest(pool, typedCompound, 3).catch(() => [])) || []).map((x) => (typeof x === "string" ? x : x.name || x.name_ar || "")).filter(Boolean) : [] });
        }
        const c = compoundCheck.get(key);
        if (c.unknown) {
          unknownCompound = true;
          warnings.push(NOTE.compoundUnknown(typedCompound, c.near, lang));
        }
      }
      // A likely duplicate: an active unit in the agency, or an earlier row of this sheet (never a block, only a warning).
      const dup = await findDup(ev.listing);
      if (dup) warnings.push(NOTE.dupDb(dup, lang));
      if (dup && source === "chat") {
        const ex = await Store.findByCode(pool, broker.agency_id, dup);
        const evMerge = ex && Authz.canEdit(broker, ex) ? Rules.evaluate(composeRow(ex, dropEchoes(ex, JSON.parse(JSON.stringify(p.draft))), lang), { lang }) : null;
        if (evMerge?.ok) {
          const patchM = Edits.diffPatch(ex, evMerge.listing);
          const item = {
            ...base,
            kind: "review",
            dup_code: ex.code,
            fields: ev.listing,
            warnings,
            existing_line: stripLine(Describe.compactLine({ ...ex }, lang)),
            merge: { listing_id: ex.id, version: ex.version, code: ex.code, patch: patchM, before: Object.fromEntries(Object.keys(patchM).map((k) => [k, ex[k] === undefined ? null : ex[k]])), changes: describeChanges(ex, patchM, lang) }
          };
          rememberNew(item);
          items.push(item);
          continue;
        }
      }
      if (!dup) {
        const twin = twinOf(ev.listing);
        if (twin) warnings.push(NOTE.dupRow(twin.row, lang));
      }
      const item = { ...base, kind: "new", fields: ev.listing, warnings, ...(unknownCompound ? { unknown_compound: true } : {}) };
      rememberNew(item);
      items.push(item);
    }
  }

  const counts = items.reduce((acc, i) => ({ ...acc, [i.kind]: (acc[i.kind] || 0) + 1 }), {});
  // Whether the sheet had an owner phone column at all (the review says so when it had none).
  const mapped = Array.isArray(sheet.mapped) ? sheet.mapped : null;
  const info = source === "chat" ? null : { no_phone_column: mapped ? !mapped.includes("owner_phone") : !sheet.rows.some((r) => r.cells?.owner_phone !== undefined) };
  return { items, counts, ...(info ? { info } : {}), ...(remembered ? { remembered } : {}) };
}

/**
 * The cells a unit cannot be saved without, by the SAME rules as the add and edit unit forms: the field rules' blockers
 * (sale or rent, type, place, price, area, bedrooms for an apartment or a villa, …) and an owner phone (createListing).
 * Used by the WhatsApp import's preview, review cards and Edit window, so they never disagree with the unit form.
 * @returns {string[]} cell keys (listing_type, property_type, compound, price_value, area_value, bedrooms, owner_phone, …)
 */
function readCells(cells = {}) {
  const price = Mixed.installmentOf(cells.price_value) ? { value: cells.price_value, usd: false } : Mixed.cellPrice(cells.price_value);
  const row = SheetImport.rowToDraft(price.value === cells.price_value ? cells : { ...cells, price_value: price.value });
  if (price.usd && row.draft) row.draft.details = { ...(row.draft.details || {}), currency: "USD" };
  if (price.eur && row.draft) row.draft.details = { ...(row.draft.details || {}), currency: "EUR" };
  return row;
}

/** A unit's listing fields from a post's cells, the way the import plan composes them (the app turns them into its form). */
function fieldsOfCells(cells = {}, lang = "ar") {
  const row = readCells(cells);
  return composeRow(null, JSON.parse(JSON.stringify(row.draft || {})), lang);
}

function missingCells(cells = {}, lang = "ar") {
  const row = readCells(cells);
  const out = new Set(row.errors.map((e) => ERROR_NEEDS[e]).filter(Boolean));
  if (!row.errors.length || row.draft) {
    const ev = Rules.evaluate(composeRow(null, JSON.parse(JSON.stringify(row.draft || {})), lang), { lang });
    for (const k of needsOf(ev.blockers || [])) out.add(k);
  }
  if (!require("../../domain/phone").normalizePhone(row.draft?.details?.owner_phone ?? cells.owner_phone)) out.add("owner_phone");
  return [...out];
}

const MAX_CELL = 600;
const EDITABLE = new Set(SheetImport.COLUMNS.map(([k]) => k));
const countKinds = (items) => items.reduce((acc, i) => ({ ...acc, [i.kind]: (acc[i.kind] || 0) + 1 }), {});

/**
 * Edits one row of a ready Excel plan and plans just that row again from the edited cells, so it goes through the same
 * parsing and rules as an upload. Any known column can be edited (a missing "sale or rent" included).
 * @param {Object} cells - field key → new text
 * @returns {Promise<boolean>} false when the plan is not ready, expired, has no stored sheet or the row is unknown
 */
async function editExcelRow(pool, broker, id, rowNumber, cells, { lang = "ar" } = {}) {
  const imp = await loadImport(pool, broker, id);
  if (!imp || imp.kind !== "excel" || imp.status !== "ready" || new Date(imp.expires_at) <= new Date()) return false;
  const { rows, items } = imp.payload;
  const target = Array.isArray(rows) ? rows.find((r) => r.rowNumber === Number(rowNumber)) : null;
  // A row an Apply already wrote is not planned again.
  if (appliedRows(imp).has(Number(rowNumber))) return false;
  const at = Array.isArray(items) ? items.findIndex((i) => i.row === Number(rowNumber)) : -1;
  if (!target || at < 0) return false;
  const oldType = target.cells.property_type;
  const manual = { ...(target.manual || {}) };
  for (const [key, v] of Object.entries(cells || {})) {
    if (!EDITABLE.has(key)) continue;
    if (key === "code") {
      delete target.code_made;
      delete target.code_odd;
    }
    const value = String(v ?? "").slice(0, MAX_CELL).trim();
    const changed = String(target.cells[key] ?? "").trim() !== value;
    // A value the person changed is theirs now, no longer "read from text".
    if (target.from_text && changed) target.from_text = target.from_text.filter((k) => k !== key);
    if (value) target.cells[key] = value;
    else delete target.cells[key];
    if (changed) manual[key] = value || null;
  }
  target.manual = manual;
  // A type word the app did not know, fixed by hand in the review, is learned for the next upload.
  const newType = SheetImport.propertyType(target.cells.property_type);
  if (typeKey(oldType) && !SheetImport.propertyType(oldType) && newType) await savePrefs(pool, broker.agency_id, { types: { [typeKey(oldType)]: newType } });
  const oldCode = items[at].code;
  const plan = (rowsToPlan) => planExcel(pool, broker, { rows: rowsToPlan }, { lang, source: imp.payload.source || null });
  const markRepeat = (item) => {
    if (item.code && ["new", "changed"].includes(item.kind) && items.some((i) => i.row !== item.row && i.code === item.code && ["new", "changed"].includes(i.kind))) {
      Object.assign(item, { kind: "invalid", reasons: [lang === "en" ? "Code repeated in the sheet" : "الكود مكرر في الشيت"], needs: ["code"] });
    }
  };
  const [item] = (await plan([target])).items;
  markRepeat(item);
  items[at] = item;
  // The twins of the old code were marked "repeated" only because of this row: plan them again now that it has moved on.
  if (oldCode && item.code !== oldCode) {
    const thrown = rowSet(imp.payload.discarded);
    const applied = appliedRows(imp);
    const twins = items.filter((i) => i.row !== item.row && i.code === oldCode && i.kind === "invalid" && (i.reasons || []).some((r) => /Code repeated in the sheet|الكود مكرر في الشيت/.test(r)) && !thrown.has(i.row) && !applied.has(i.row));
    const twinRows = rows.filter((r) => twins.some((t) => t.row === r.rowNumber));
    if (twinRows.length) {
      for (const fresh of (await plan(twinRows)).items) {
        items[items.findIndex((i) => i.row === fresh.row)] = fresh;
        markRepeat(fresh);
      }
    }
  }
  const columns = [...new Set([...(imp.payload.columns || []), ...Object.keys(target.cells)])];
  const info = imp.payload.info ? { ...imp.payload.info, no_phone_column: !columns.includes("owner_phone") } : imp.payload.info;
  return savePayload(pool, id, imp, { ...imp.payload, items, counts: countKinds(items), columns, ...(info ? { info } : {}) });
}

/** Writes a whole payload only if nobody changed the row since it was loaded (xmin) and it is still ready; false when refused. */
async function savePayload(pool, id, imp, payload) {
  const res = await pool.query("UPDATE web_imports SET payload = $2::jsonb WHERE id = $1 AND status = 'ready' AND xmin::text = $3", [id, JSON.stringify(payload), imp.row_version]);
  return res.rowCount > 0;
}

/* Batch changes: one decision for every row it fits (rent for the whole sheet, how to read several prices, a dollar rate). */

const cellText = (r, k) => (r.cells[k] === undefined || r.cells[k] === null ? "" : String(r.cells[k]));

const hasSeveralPrices = (r) => {
  const t = cellText(r, "price_value");
  return Boolean(t) && !Mixed.FOREIGN.test(t) && SheetImport.money(t) === null && Mixed.priceText(t)?.ambiguous === true;
};

const isDollars = (r) => Mixed.dollars(cellText(r, "price_value")) !== null;
const typeKey = (v) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** The type words the sheet uses that the app does not know, most used first: [{ value, count }]. */
function unknownTypes(rows) {
  const seen = new Map();
  for (const r of rows) {
    const v = typeKey(r.cells.property_type);
    if (v && !SheetImport.propertyType(v)) seen.set(v, (seen.get(v) || 0) + 1);
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([value, count]) => ({ value, count }));
}

/** What a word in the type column can also be: a place (the compound) or noise. */
const TYPE_WORD_CHOICES = ["compound", "ignore"];

// What an unknown word in the type column can be: not only a compound or a unit type. "field:value" carries the value
// (a compound name from the place search, a floor, a finishing key, ...); "notes" and "ignore" keep the word in the notes.
const WORD_FIELDS = ["type", "compound", "floor", "finishing", "furnishing", "features", "notes", "ignore"];

const FINISHING_KEYS = Object.keys(Describe.FINISHING_LABELS);
const FURNISHING_KEYS = Object.keys(Describe.FURNISHING_LABELS);

/** "floor:3" → { field: "floor", payload: "3" }; a bare type key, "compound" or "ignore" is read as before; null when not valid. */
function parseWordChoice(value) {
  const v = String(value ?? "");
  if (TYPE_KEYS.includes(v)) return { field: "type", payload: v };
  if (TYPE_WORD_CHOICES.includes(v) || v === "notes") return { field: v, payload: "" };
  const i = v.indexOf(":");
  if (i < 1) return null;
  const field = v.slice(0, i);
  const payload = v.slice(i + 1).replace(/\s+/g, " ").trim().slice(0, 120);
  if (!WORD_FIELDS.includes(field) || field === "notes" || field === "ignore") return null;
  if (field === "type") return TYPE_KEYS.includes(payload) ? { field, payload } : null;
  if (field === "finishing") return FINISHING_KEYS.includes(payload) ? { field, payload } : null;
  if (field === "furnishing") return FURNISHING_KEYS.includes(payload) ? { field, payload } : null;
  return { field, payload };
}

/** The field an unknown word most likely is, to pre-pick the dropdown: a known place, a floor, a finishing or furnishing word, else notes. */
function suggestWordField(word, place = null) {
  const w = String(word ?? "").replace(/\s+/g, " ").trim();
  if (place) return { field: "compound", payload: place };
  if (/(^|\s)(\d{1,2}(st|nd|rd|th)?\s*floor|floor\s*\d{1,2}|الدور|دور)(\s|$)/i.test(w)) return { field: "floor", payload: (w.match(/\d{1,2}/) || [""])[0] };
  const fin = SheetImport.finishing(w);
  if (fin) return { field: "finishing", payload: fin };
  const fur = SheetImport.furnishing(w);
  if (fur) return { field: "furnishing", payload: fur };
  return { field: "notes", payload: "" };
}

const TYPE_KEYS = ["apartment", "duplex", "penthouse", "chalet", "studio", "villa", "townhouse", "triplex", "triplex_roof", "sky_loft", "basement", "i_villa", "twin_villa", "maisonette", "office", "shop", "clinic", "commercial", "land", "roof"];

/**
 * Which of the unknown type-column words are approved places (the source list: compounds, areas), so the review offers
 * "this is a compound" first. → { word: place name }
 */
async function typeWordPlaces(pool, words = []) {
  const out = {};
  if (!words.length) return out;
  const Places = require("../../domain/mapPlaces");
  const { rows } = await pool.query("SELECT id, name_en, name_ar, aliases, verified, area_id, subzone_id FROM map_places WHERE approved").catch(() => ({ rows: [] }));
  const index = Places.buildIndex(rows);
  for (const w of words) {
    const id = index.get(Places.placeKey(w));
    const row = id && rows.find((r) => r.id === id);
    if (row) out[w] = row.name_en || row.name_ar;
  }
  return out;
}

/** How many rows each batch action would touch, for the review page. */
function batchStats(payload) {
  const applied = rowSet(payload.applied_rows);
  const rows = (payload.rows || []).filter((r) => !applied.has(r.rowNumber));
  return {
    no_type: (payload.items || []).filter((i) => i.kind === "invalid" && (i.needs || []).includes("listing_type")).length,
    several_prices: rows.filter(hasSeveralPrices).length,
    // How many rows each price choice will change (same rule as batchExcel).
    price_pick_ok: Object.fromEntries(["long", "first"].map((c) => [c, rows.filter((r) => hasSeveralPrices(r) && pickPriceFor(cellText(r, "price_value"), c) !== null).length])),
    dollars: rows.filter(isDollars).length,
    status_hints: payload.defaults?.status_words ? [] : (() => {
      const by = {};
      for (const r of rows) {
        const h = SheetImport.statusHint(r.cells);
        if (h) by[h] = (by[h] || 0) + 1;
      }
      return Object.entries(by).map(([status, count]) => ({ status, count }));
    })(),
    remembered: payload.remembered || {},
    unknown_types: unknownTypes(rows)
  };
}

/**
 * Applies one batch change to a ready Excel plan's cells and plans the sheet again.
 * @param {{ action: "listing_type"|"price_pick"|"type_map", value: string, scope?: "missing"|"all" }} change
 * @returns {Promise<{ touched: number } | null>} null when the plan is not ready or expired
 */
async function batchExcel(pool, broker, id, { action, value, scope = "missing", from = "" }, { lang = "ar" } = {}) {
  const imp = await loadImport(pool, broker, id);
  if (!imp || imp.kind !== "excel" || imp.status !== "ready" || new Date(imp.expires_at) <= new Date()) return null;
  const allRows = Array.isArray(imp.payload.rows) ? imp.payload.rows : [];
  // Rows an Apply already wrote are left alone: a batch change only touches (and plans again) the rows still to be applied.
  const applied = appliedRows(imp);
  const rows = allRows.filter((r) => !applied.has(r.rowNumber));
  const defaults = { ...(imp.payload.defaults || {}) };
  let columns = imp.payload.columns;
  const original = (r, text) => {
    r.cells.notes = [r.cells.notes, `${lang === "en" ? "Price in the sheet" : "السعر في الشيت"}: ${text}`].filter(Boolean).join(" · ");
  };
  let touched = 0;
  if (action === "listing_type" && ["rent", "sale"].includes(value)) {
    for (const r of rows) {
      if (scope === "all" || !cellText(r, "listing_type").trim()) {
        r.cells.listing_type = value;
        r.manual = { ...(r.manual || {}), listing_type: value };
        touched++;
      }
    }
    defaults.listing_type = value;
  } else if (action === "owner_phone") {
    // One owner phone for every row that has none (scope "all": for every row).
    const phone = require("../../domain/phone").normalizePhone(value);
    if (!phone) return { touched: 0, error: "bad_phone" };
    for (const r of rows) {
      if (scope === "all" || !cellText(r, "owner_phone").trim()) {
        r.cells.owner_phone = String(value).trim().slice(0, 40);
        r.manual = { ...(r.manual || {}), owner_phone: r.cells.owner_phone };
        touched++;
      }
    }
    if (touched && Array.isArray(columns)) columns = [...new Set([...columns, "owner_phone"])];
  } else if (action === "price_pick" && ["long", "first"].includes(value)) {
    for (const r of rows) {
      if (!hasSeveralPrices(r)) continue;
      const v = pickPriceFor(cellText(r, "price_value"), value);
      if (!v) continue;
      original(r, cellText(r, "price_value"));
      r.cells.price_value = v;
      r.manual = { ...(r.manual || {}), price_value: v, notes: r.cells.notes };
      touched++;
    }
  } else if (action === "type_map" && parseWordChoice(value) && typeKey(from)) {
    const choice = parseWordChoice(value);
    for (const r of rows) {
      if (typeKey(r.cells.property_type) === typeKey(from) && !SheetImport.propertyType(r.cells.property_type)) {
        const word = String(r.cells.property_type).replace(/\s+/g, " ").trim();
        const m = { ...(r.manual || {}) };
        if (choice.field === "compound") {
          // The word in the type column is a place: the person says it is the unit's compound (as typed, or the one picked from the
          // place search), so it replaces the tab-name guess.
          r.cells.compound = choice.payload || word;
          delete r.cells.property_type;
          m.compound = r.cells.compound;
          m.property_type = null;
        } else if (choice.field === "notes" || choice.field === "ignore") {
          // Not a type and not a place (a typo, a note): dropped from the type, kept in the notes.
          r.cells.notes = [r.cells.notes, word].filter(Boolean).join(" · ");
          delete r.cells.property_type;
          m.notes = r.cells.notes;
          m.property_type = null;
        } else if (choice.field === "floor" || choice.field === "finishing" || choice.field === "furnishing") {
          r.cells[choice.field] = choice.payload || word;
          delete r.cells.property_type;
          m[choice.field] = r.cells[choice.field];
          m.property_type = null;
        } else if (choice.field === "features") {
          r.cells.features = [r.cells.features, choice.payload || word].filter(Boolean).join("، ");
          delete r.cells.property_type;
          m.features = r.cells.features;
          m.property_type = null;
        } else {
          r.cells.property_type = choice.payload;
          m.property_type = choice.payload;
        }
        r.manual = m;
        touched++;
      }
    }
  }
  if (action === "status_words" && ["yes", "no"].includes(value)) {
    // Asked once: yes sets rented or sold units to sold and closed ones to archived; the answer is remembered.
    defaults.status_words = value;
    await savePrefs(pool, broker.agency_id, { status_words: value === "yes" });
    if (value === "yes") {
      for (const r of rows) {
        const hint = SheetImport.statusHint(r.cells);
        if (hint) {
          r.cells.status = hint;
          touched++;
        }
      }
    }
    if (!touched) {
      return (await savePayload(pool, id, imp, { ...imp.payload, defaults })) ? { touched: 0 } : { touched: 0, error: "conflict" };
    }
  } else if (action === "forget_prefs") {
    await forgetPrefs(pool, broker.agency_id);
    return (await savePayload(pool, id, imp, { ...imp.payload, remembered: {} })) ? { touched: 0 } : { touched: 0, error: "conflict" };
  }
  if (!touched) return { touched: 0 };
  if (action === "price_pick") await savePrefs(pool, broker.agency_id, { price_pick: value });
  if (action === "type_map") await savePrefs(pool, broker.agency_id, { types: { [typeKey(from)]: value } });
  const oldItems = imp.payload.items || [];
  const appliedCodes = oldItems.filter((i) => applied.has(i.row) && i.code).map((i) => i.code);
  const plan = await planExcel(pool, broker, { rows, skipped: imp.payload.skipped || [], mapped: columns }, { lang, source: imp.payload.source || null, seenCodes: appliedCodes });
  // The rows an Apply wrote keep their item; the others take the new plan (one item per row, in the old order).
  const fresh = new Map(plan.items.map((i) => [i.row, i]));
  const items = applied.size ? oldItems.map((o) => (applied.has(o.row) ? o : fresh.get(o.row) || o)) : plan.items;
  if (!(await savePayload(pool, id, imp, { ...imp.payload, ...plan, items, counts: countKinds(items), rows: allRows, defaults, ...(columns ? { columns } : {}) }))) return { touched: 0, error: "conflict" };
  return { touched };
}

module.exports = { sameCompoundAs, escapeRegex, escapeLike, planExcel, fieldsOfCells, missingCells, editExcelRow, TYPE_WORD_CHOICES, WORD_FIELDS, FINISHING_KEYS, FURNISHING_KEYS, parseWordChoice, suggestWordField, TYPE_KEYS, typeWordPlaces, batchStats, batchExcel };
