// lib/images.js — Listing photo normalization (WhatsApp and web uploads share it). In memory only.
"use strict";

const sharp = require("sharp");

// Sharp threads and cache sized for the 2-core OCI server (app container memory limit in docs/runbook.md section 2a).
sharp.concurrency(2);
sharp.cache({ items: 50, memory: 128 });

const MAX_PHOTOS = 15;
// The largest picture that is decoded (width x height): a 50 MP phone photo fits, anything bigger is refused before it is unpacked.
const MAX_PIXELS = 52_000_000;

/** sharp() with that limit: every picture that came from a person or from storage is opened through this. */
const openImage = (input, options = {}) => sharp(input, { limitInputPixels: MAX_PIXELS, ...options });

/**
 * Normalizes a photo buffer before storage: auto-rotates via EXIF, bounds inside 1600x1600,
 * outputs progressive mozjpeg Q78.
 */
async function normalizeImageBuffer(rawBuffer) {
  return await openImage(rawBuffer)
    .rotate()
    .resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 78, progressive: true, mozjpeg: true })
    .toBuffer();
}

/** The small copy shown on unit cards: 360x270, cropped to fill, light JPEG (about 20 KB). */
async function makeThumbBuffer(rawBuffer) {
  return await openImage(rawBuffer)
    .rotate()
    .resize(360, 270, { fit: "cover", position: "attention" })
    .jpeg({ quality: 70, progressive: true })
    .toBuffer();
}

/** A broker profile photo: 512x512 square crop, JPEG. */
async function makeAvatarBuffer(rawBuffer) {
  return await openImage(rawBuffer).rotate().resize(512, 512, { fit: "cover", position: "attention" }).jpeg({ quality: 80 }).toBuffer();
}

module.exports = { MAX_PHOTOS, MAX_PIXELS, openImage, normalizeImageBuffer, makeThumbBuffer, makeAvatarBuffer };
