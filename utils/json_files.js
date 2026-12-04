// Changes to project profiles and to config.json: read the file, let a
// function change the data, write it back (atomically), all under the
// file's lock (file_lock.js). Rundowns have their own store with the same
// rule (rundown_store.js), because they are also held in memory.

const fs = require('fs');
const path = require('path');
const { withLock } = require('./file_lock.js');
const { profileFile } = require('./spx_paths.js');
const { configFile, replaceConfig } = require('./spx_config.js');

// Lazy: spx_server_functions needs config.json loaded when it loads.
const spx = () => require('./spx_server_functions.js');

// Loads `file`, lets mutate(data) change it in place and saves it (unless
// mutate returns false), then calls saved(data). All under the file's
// lock. Resolves with the data, or null when there is no file. With
// create, a missing file in an existing folder starts as {}. Rejects when
// the file is not valid JSON or cannot be written.
function updateJsonFile(file, mutate, { create = false, saved = () => {} } = {}) {
  if (!file) return Promise.resolve(null);
  return withLock(file, async () => {
    let data = spx().readJson(file);
    if (data === null && create && fs.existsSync(path.dirname(file))) data = {};
    if (data === null || typeof data !== 'object') return null;
    const result = await mutate(data);
    if (result !== false) {
      await spx().writeFile(file, data);
      saved(data);
    }
    return data;
  });
}

// The profile of `project` (a plain name); null when the project does not
// exist (or has no profile, unless create).
function updateProfile(project, mutate, options) {
  return updateJsonFile(profileFile(project), mutate, options);
}

// config.json, and the running config: once saved, the saved data is the
// running config (spx_config.js), as it is after a restart.
function updateConfig(mutate) {
  return updateJsonFile(configFile(), mutate, {
    saved: (data) => {
      replaceConfig(data);
    },
  });
}

module.exports = { updateJsonFile, updateProfile, updateConfig };
