// api/avatar.js — The signed-in broker's own profile photo: PUT /me/avatar (multipart field "photo") and DELETE /me/avatar.
// The work lives in services/avatar.js (the web settings page uses it too).
"use strict";

const Avatar = require("../services/avatar");
const { uploads } = require("../web/uploads");

const AVATAR = { name: "photo", maxCount: 1, accept: /^image\/(jpeg|png|webp)$/ };

function register(api, { pool }) {
  const upload = uploads([AVATAR], { maxMb: 2 });

  api.put("/me/avatar", upload, async (req, res) => {
    const out = await Avatar.setAvatar(pool, req.session.broker, req.files?.photo?.[0], "app");
    if (out.error) return res.status(out.error === "storage_unavailable" ? 503 : 422).json({ error: out.error });
    return res.json({ avatarUrl: out.avatarUrl });
  });

  api.delete("/me/avatar", async (req, res) => {
    await Avatar.clearAvatar(pool, req.session.broker, "app");
    return res.json({ avatarUrl: null });
  });
}

module.exports = { register };
