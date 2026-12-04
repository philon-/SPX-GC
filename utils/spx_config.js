// The running config (config.json) and the path of its file.
//
// `config` is one object for the life of the process: loading config.json
// (spx_getconf.js) and saving it (json_files.js updateConfig) replace its
// contents, so a module that holds it always reads the current settings.
// Before config.json is loaded it is empty.

const config = {};
let file = '';

// Makes `data` the running config.
function replaceConfig(data) {
  for (const key of Object.keys(config)) delete config[key];
  Object.assign(config, data);
}

// The path of config.json; '' when it could not be read.
function configFile() {
  return file;
}

function setConfigFile(path) {
  file = path || '';
}

module.exports = { config, replaceConfig, configFile, setConfigFile };
