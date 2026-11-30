'use strict';

/**
 * Per-site storage of the equipment scope (core/scope.js): `scope.json` in the app state folder on the station. The
 * file belongs to the site, so enabling equipment never touches code or the shipped app. A missing or damaged file
 * reads as an empty scope: everything OFF.
 */

const path = require('node:path');
const { readJson, writeJsonAtomic } = require('./persist');
const Scope = require('./scope');

const FILE = 'scope.json';

/** @param {string} root */
function scopeFile(root) { return path.join(root, FILE); }

/** @param {string|null|undefined} root */
function load(root) {
  if (!root) return Scope.emptyScope();
  return Scope.normalize(readJson(scopeFile(root)));
}

/** @param {string} root @param {any} scope */
function save(root, scope) {
  const clean = Scope.normalize(scope);
  writeJsonAtomic(scopeFile(root), clean);
  return clean;
}

module.exports = { FILE, scopeFile, load, save };
