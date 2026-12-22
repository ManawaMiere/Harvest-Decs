// Bumps the app version in package.json and package-lock.json before a
// local Windows build (build-windows-installer.bat, 2026-12-20).
//
//   node build-assets/bump-version.js minor   1.0.0 -> 1.1.0  (small fix, +0.1)
//   node build-assets/bump-version.js major   1.4.0 -> 2.0.0  (big change)
//
// Prints the short version used in the built file names on its own line:
// "1.1" (major.minor), or "1.1.3" if a patch number was ever set by hand.
// electron-builder needs a full x.y.z version in package.json, so that
// stays three-part; only the file name uses the short form, to match the
// owner's Name_vX.Y_YYYY-MM-DD naming rule.
//
// Rewrites both files with JSON.stringify(..., 2) plus a trailing newline,
// which is how npm itself writes them, keeping each file's own line endings
// (both are CRLF on the owner's PC). Checked against the real files on
// 2026-12-20: a parse + rewrite with no change is byte-identical, so only
// the version lines change. Exits non-zero, changing nothing, on
// any problem, so the .bat can stop before building.
'use strict';
const fs = require('fs');
const path = require('path');

const kind = process.argv[2];
if (kind !== 'minor' && kind !== 'major') {
  console.error('Usage: node build-assets/bump-version.js minor|major');
  process.exit(1);
}

const root = path.join(__dirname, '..');
const pkgPath = path.join(root, 'package.json');
const lockPath = path.join(root, 'package-lock.json');

// Same text back out, in the file's own line endings (CRLF or LF).
function serialize(obj, raw) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  return JSON.stringify(obj, null, 2).replace(/\n/g, eol) + eol;
}

const pkgRaw = fs.readFileSync(pkgPath, 'utf8');
const pkg = JSON.parse(pkgRaw);
const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(pkg.version));
if (!m) {
  console.error('package.json version "' + pkg.version + '" is not in x.y.z form.');
  process.exit(1);
}
let [major, minor, patch] = m.slice(1).map(Number);
if (kind === 'major') { major += 1; minor = 0; patch = 0; }
else { minor += 1; patch = 0; }
const full = major + '.' + minor + '.' + patch;

// Read the lock before writing anything, so a broken lock file stops the
// bump with neither file changed.
let lock = null;
let lockRaw = '';
if (fs.existsSync(lockPath)) {
  lockRaw = fs.readFileSync(lockPath, 'utf8');
  lock = JSON.parse(lockRaw);
  lock.version = full;
  if (lock.packages && lock.packages['']) lock.packages[''].version = full;
}

pkg.version = full;
fs.writeFileSync(pkgPath, serialize(pkg, pkgRaw));
if (lock) fs.writeFileSync(lockPath, serialize(lock, lockRaw));

console.log(patch ? full : major + '.' + minor);
