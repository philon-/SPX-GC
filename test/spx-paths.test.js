// Unit tests of utils/spx_paths.js (no server).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveInside, isPlainName, datarootFolder, projectFolder, profileFile, rundownFolder, rundownFile, rundownPath } = require('../utils/spx_paths.js');
const { config, replaceConfig } = require('../utils/spx_config.js');

describe('resolveInside', () => {
  let dir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spx-paths-'));
    fs.mkdirSync(path.join(dir, 'root', 'sub'), { recursive: true });
  });
  after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('allows paths inside root and root itself', () => {
    const root = path.join(dir, 'root');
    assert.equal(resolveInside(root, 'sub', 'a.json'), path.join(root, 'sub', 'a.json'));
    assert.equal(resolveInside(root, root), root);
  });

  // Only a first segment that is exactly ".." leaves the root; a name that
  // merely starts with two dots is an ordinary entry inside it.
  it('allows names that start with ".." inside root', () => {
    const root = path.join(dir, 'root');
    assert.equal(resolveInside(root, '..foo'), path.join(root, '..foo'));
    assert.equal(resolveInside(root, '..foo', 'a.json'), path.join(root, '..foo', 'a.json'));
    assert.equal(resolveInside(root, 'sub', '..', '..foo'), path.join(root, '..foo'));
  });

  it('refuses paths outside root', () => {
    const root = path.join(dir, 'root');
    assert.equal(resolveInside(root, '..'), null);
    assert.equal(resolveInside(root, 'sub', '..', '..', 'x'), null);
    assert.equal(resolveInside(root, path.join(dir, 'rootish')), null, 'prefix of the name is not inside');
    assert.equal(resolveInside(root, path.parse(dir).root), null);
    assert.equal(resolveInside(null, 'x'), null);
  });

  // macOS: /var is a symlink to /private/var, and process.cwd() reports the
  // resolved name. Another name for the root folder must count as inside.
  it('accepts another name of the same root folder (symlink)', (t) => {
    const alias = path.join(dir, 'alias');
    try {
      fs.symlinkSync(path.join(dir, 'root'), alias, 'junction');
    } catch (error) {
      return t.skip('cannot create symlinks here: ' + error.code);
    }
    const root = path.join(dir, 'root');
    assert.equal(resolveInside(root, path.join(alias, 'sub')), path.join(alias, 'sub'));
    assert.equal(resolveInside(root, path.join(alias, 'sub', 'new.json')), path.join(alias, 'sub', 'new.json'), 'file not created yet');
    assert.equal(resolveInside(alias, path.join(root, 'sub')), path.join(root, 'sub'));
    assert.equal(resolveInside(root, path.join(alias, '..', 'x')), null);
  });
});

describe('isPlainName', () => {
  it('accepts names and refuses paths', () => {
    assert.equal(isPlainName('MyFirstRundown.json'), true);
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', '../x', 'a\0b', undefined]) {
      assert.equal(isPlainName(bad), false, JSON.stringify(bad));
    }
  });
});

describe('project and rundown paths', () => {
  let dir;
  let savedConfig;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spx-dataroot-'));
    savedConfig = { ...config };
    replaceConfig({ general: { dataroot: path.join(dir, 'DATAROOT') } });
  });
  after(() => {
    replaceConfig(savedConfig);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('builds the files of a project inside the configured dataroot', () => {
    const root = path.join(dir, 'DATAROOT');
    assert.equal(datarootFolder(), root);
    assert.equal(projectFolder('Show'), path.join(root, 'Show'));
    assert.equal(profileFile('Show'), path.join(root, 'Show', 'profile.json'));
    assert.equal(rundownFolder('Show'), path.join(root, 'Show', 'data'));
    assert.equal(rundownFile('Show', 'Evening'), path.join(root, 'Show', 'data', 'Evening.json'));
  });

  it('follows a dataroot changed while running', () => {
    const before = { ...config };
    replaceConfig({ general: { dataroot: path.join(dir, 'OTHER') } });
    try {
      assert.equal(rundownFile('Show', 'Evening'), path.join(dir, 'OTHER', 'Show', 'data', 'Evening.json'));
    } finally {
      replaceConfig(before);
    }
  });

  it('refuses names that are not plain names', () => {
    for (const bad of ['', '.', '..', '../x', 'a/b', 'a\\b', undefined, null]) {
      assert.equal(projectFolder(bad), null, 'project ' + JSON.stringify(bad));
      assert.equal(profileFile(bad), null, 'profile ' + JSON.stringify(bad));
      assert.equal(rundownFile(bad, 'Evening'), null, 'project of rundown ' + JSON.stringify(bad));
      assert.equal(rundownFile('Show', bad), null, 'rundown ' + JSON.stringify(bad));
    }
  });

  it('rundownPath accepts .json files inside the dataroot only', () => {
    const root = path.join(dir, 'DATAROOT');
    const file = path.join(root, 'Show', 'data', 'Evening.json');
    assert.equal(rundownPath(file), file);
    assert.equal(rundownPath(path.join(root, 'Show', 'data', 'EVENING.JSON')), path.join(root, 'Show', 'data', 'EVENING.JSON'));
    for (const bad of ['', null, path.join(root, 'Show', 'profile.txt'), path.join(dir, 'elsewhere.json'), path.join(root, '..', 'x.json')]) {
      assert.equal(rundownPath(bad), null, JSON.stringify(bad));
    }
  });
});
