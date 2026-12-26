// tests/harness/fake-supabase.js — In-memory stand-in for lib/supabase.js (same exports)
"use strict";

const objects = new Map(); // storage path -> Buffer
const BASE = "https://storage.test/listing-images/";

const pathOf = (urlOrPath) => String(urlOrPath || "").replace(BASE, "").replace(/^\/+/, "");

module.exports = {
  // --- lib/supabase.js API ---
  supabase: null,
  imageType: (...args) => jest.requireActual("../../lib/supabase").imageType(...args),
  uploadListingImage: async (agencyId, storagePath, buffer) => {
    if (!buffer || !storagePath) return null;
    objects.set(pathOf(storagePath), buffer);
    return pathOf(storagePath);
  },
  uploadFlyerImage: async (agencyId, storagePath, buffer) => {
    objects.set(pathOf(storagePath), buffer);
    return pathOf(storagePath);
  },
  uploadAgencyLogo: async (agencyId, storagePath, buffer) => {
    objects.set(pathOf(storagePath), buffer);
    return pathOf(storagePath);
  },
  uploadProjectFile: async (agencyId, storagePath, buffer) => {
    objects.set(pathOf(storagePath), buffer);
    return pathOf(storagePath);
  },
  copyForPrivacy: async (value) => value, // no private bucket in the fake
  hasPrivateBucket: false,
  photoUrl: (value) => {
    if (!value || typeof value !== "string") return null;
    if (/^https?:\/\//i.test(value)) return value;
    return BASE + pathOf(value);
  },
  thumbKey: (value) => (!value || typeof value !== "string" || /^https?:\/\//i.test(value) ? null : "thumbs/" + pathOf(value)),
  thumbUrl: (value) => {
    if (!value || typeof value !== "string") return null;
    if (/^https?:\/\//i.test(value)) return value;
    return BASE + "thumbs/" + pathOf(value);
  },
  uploadThumb: async () => true,
  createSignedUpload: async (storagePath) => "https://storage.test/upload/sign/" + pathOf(storagePath) + "?token=test",
  objectInfo: async (keyOrUrl) => {
    const buf = objects.get(pathOf(keyOrUrl));
    return buf ? { size: buf.length, contentType: "image/jpeg" } : null;
  },
  IMAGE_TYPE: /^image\/(jpe?g|png|webp)\b/i,
  copyImage: async (from, to, maxBytes) => {
    const buf = objects.get(pathOf(from));
    if (!buf || buf.length > maxBytes) return false;
    objects.set(pathOf(to), buf);
    return true;
  },
  downloadListingImage: async (keyOrUrl) => {
    if (typeof keyOrUrl !== "string" || !keyOrUrl) return null;
    const buffer = objects.get(pathOf(keyOrUrl));
    return buffer ? { buffer, mimeType: "image/jpeg" } : null;
  },
  deleteStorageFiles: async (paths = []) => {
    for (const p of paths) objects.delete(pathOf(p));
    return true;
  },

  // --- test controls ---
  objects,
  BASE,
  reset() {
    objects.clear();
  }
};
