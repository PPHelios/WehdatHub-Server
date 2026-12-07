"use strict";

/** Owners and team leads show no photo or initials circle; managers, brokers and data entry do. */
const HIDDEN_AVATAR_ROLES = new Set(["owner"]);

const hidesAvatar = (role) => HIDDEN_AVATAR_ROLES.has(role);

module.exports = { hidesAvatar };
