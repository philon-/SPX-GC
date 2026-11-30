// One queue per file: withLock(file, fn) runs fn after earlier queued work
// on the same file has finished. Every read-change-write of a rundown,
// profile or config file goes through it (see rundown_store.js and
// json_files.js), so two requests cannot both read the old contents and
// one of them overwrite the other's change.

const path = require('path');

const locks = new Map(); // key -> tail promise of the queue

// Same file, same key (Windows paths are case-insensitive).
function fileKey(file) {
  const resolved = path.resolve(String(file));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function withLock(file, fn) {
  const k = fileKey(file);
  const previous = locks.get(k) || Promise.resolve();
  const run = previous.then(() => fn());
  const tail = run.catch(() => {}); // a failed step must not block the queue
  locks.set(k, tail);
  tail.then(() => {
    if (locks.get(k) === tail) locks.delete(k);
  });
  return run;
}

module.exports = { withLock, fileKey };
