// domain/portalEnquiry.js — Reads a forwarded portal enquiry (Bayut, Dubizzle, Nawy: the same message format) (pure).
// Takes only what the message states: the portal, the client's name, the property link and the listing number in
// that link. It never guesses a unit, a phone or a code, and it returns null for anything else.
"use strict";

const PORTALS = {
  bayut: "Bayut",
  بيوت: "Bayut",
  dubizzle: "Dubizzle",
  دوبيزل: "Dubizzle",
  nawy: "Nawy",
  ناوي: "Nawy",
  "property finder": "Property Finder",
  propertyfinder: "Property Finder",
  "بروبرتي فايندر": "Property Finder"
};
const ENQUIRY = /(?:new\s+enquiry\s+on|استفسار\s+جديد\s+(?:على|من|في))\s+(bayut|dubizzle|nawy|property\s*finder|بيوت|دوبيزل|ناوي|بروبرتي\s*فايندر)(?=\s|$|[.,!])/i;
const LINK = /https?:\/\/[^\s<>"']+/i;
const NAME = /^[ \t]*(?:Name|الاسم)[ \t]*:[ \t]*(.+)$/im;

/**
 * @returns {{portal: string, name: string|null, link: string, listingNo: string|null}|null}
 */
function parse(text) {
  const s = String(text || "");
  const m = s.match(ENQUIRY);
  if (!m) return null;
  const link = (s.match(LINK) || [])[0];
  if (!link) return null;
  let path = link;
  try {
    path = new URL(link).pathname;
  } catch {
    // keep the raw link; the number search below still works on it
  }
  // The listing number is the last run of six or more digits in the path (Bayut: /pm/<number>/<uuid>).
  const runs = path.match(/\d{6,}/g);
  const nameLine = s.match(NAME);
  const name = nameLine ? nameLine[1].trim().slice(0, 120) : null;
  const portalKey = m[1].toLowerCase().replace(/\s+/g, " ");
  return {
    portal: PORTALS[portalKey] || PORTALS[portalKey.replace(/ /g, "")],
    name: name || null,
    link: link.slice(0, 1000),
    listingNo: runs ? runs[runs.length - 1] : null
  };
}

module.exports = { parse, PORTALS };
