const path = require('path');

// Pure function: given whether we're running as electron-builder's
// portable build (PORTABLE_EXECUTABLE_DIR set) and the two candidate
// base directories, returns which one the database should actually live
// in. Kept free of any Electron/`app` dependency so it's testable in
// plain Node, the same reasoning db-layer.js already uses.
function computeDataDir(isPortable, portableExecutableDir, userDataDir) {
  if (isPortable && portableExecutableDir) {
    return path.join(portableExecutableDir, 'ManawaHoneyData');
  }
  return userDataDir;
}

module.exports = { computeDataDir };
