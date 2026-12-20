// web/views/assignee.js — Who a lead is with: photo or initials, name, and "Team <lead>" (UIS c13).
// Only a colleague's name and photo; never a phone or client data. Shown to everyone who can already see the lead.
"use strict";

const { html } = require("../html");
const { L } = require("../../lib/copy");
const { hidesAvatar } = require("../../domain/avatars");
const Supabase = require("../../lib/supabase");

function assignee(l, lang) {
  if (!l.assigned_broker_id || !l.assignee_name) return html`<span class="ui-assignee is-none">${L(lang, "مش متسلم", "Unassigned")}</span>`;
  const name = l.assignee_name;
  const team = l.assignee_role === "team_lead" ? name : l.assignee_team_lead_name;
  const photo = l.assignee_avatar_url || Supabase.photoUrl(l.assignee_avatar_path);
  const initials = lang === "en" ? [...name.trim()].slice(0, 2).join("").toUpperCase() : [...name.trim()][0];
  const avatar = l.assignee_avatar_hidden || hidesAvatar(l.assignee_role) ? "" : photo
    ? html`<img class="ui-avatar sm" src="${photo}" alt="" width="24" height="24" loading="lazy">`
    : html`<span class="ui-avatar sm" aria-hidden="true">${initials}</span>`;
  return html`<span class="ui-assignee">${avatar}<span class="ui-assignee-name">${name}</span>${team ? html`<span class="ui-team-chip">${L(lang, "فريق ", "Team ")}${team}</span>` : ""}</span>`;
}

module.exports = { assignee };
