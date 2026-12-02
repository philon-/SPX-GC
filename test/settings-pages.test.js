// The project settings page (/show/<project>/config): its template browser
// and the buttons that change the project (static/js/spx_showConfig.js),
// and the application settings page (/config).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, sleep } = require('./helpers/spx-server');
const { openPage } = require('./helpers/page');
const { postForm } = require('./helpers/http');

const PROJECT = 'MyFirstProject';
const PACK = '/softpix/html/Template_Pack_1.4.0';

describe('Project settings page', () => {
  let spx;
  let page;
  before(async () => {
    spx = await startServer();
    page = await openPage(`${spx.baseUrl}/show/${PROJECT}/config`, {
      ready: (w) => w.document.querySelector('#folderList') && w.document.getElementById('curfolder').textContent !== '',
    });
  });
  after(async () => {
    try {
      await page?.close();
    } finally {
      await spx?.stop();
    }
  });

  const el = (id) => page.document.getElementById(id);
  const names = (list) => [...el(list).querySelectorAll('li')].map((li) => li.textContent);
  const shownFolder = () => el('curfolder').textContent;
  // As the server shows it: its folder with symlinks resolved (macOS /var).
  const templatesRoot = () => path.join(fs.realpathSync(spx.dir), 'ASSETS', 'templates').split(path.sep).join('/');
  const mouse = (type, target, init = {}) => target.dispatchEvent(new page.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
  const entry = (list, name) => [...el(list).querySelectorAll('li > span')].find((s) => s.textContent === name);
  const openFolderByName = async (name) => {
    const before = shownFolder();
    mouse('dblclick', entry('folderList', name));
    await page.waitFor(() => shownFolder() !== before, 'the folder ' + name);
  };
  const lastForm = () => page.forms().at(-1);

  describe('template browser', () => {
    it('starts in the templates folder', () => {
      assert.equal(shownFolder(), templatesRoot());
      assert.deepEqual(names('folderList'), ['softpix']);
    });

    it('a double click opens a folder, which lists the HTML templates of an SPX project', async () => {
      await openFolderByName('softpix');
      assert.deepEqual(names('folderList'), ['html', 'ograf']);
      assert.ok(!el('prefolder').classList.contains('disabled'));
      await openFolderByName('html');
      await openFolderByName('Template_Pack_1.4.0');
      assert.equal(shownFolder(), templatesRoot() + PACK);
      const files = names('fileList');
      assert.ok(files.includes('INFO_LEFT.html') && files.includes('NAME_RIGHT.html'), files.join());
      assert.ok(files.every((f) => /\.html?$/i.test(f)), 'templates only');
      assert.deepEqual(files, [...files].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())), 'in order');
    });

    it('up and home go back towards the templates folder', async () => {
      page.window.goUp();
      await page.waitFor(() => shownFolder() === templatesRoot() + '/softpix/html', 'one folder up');
      page.window.goHome();
      await page.waitFor(() => shownFolder() === templatesRoot(), 'the templates folder');
      // The server says this is as far up as it goes.
      assert.ok(el('homefolder').classList.contains('disabled'));
      assert.ok(el('prefolder').classList.contains('disabled'));
      assert.equal(el('browserMessage').textContent, el('templaterootmassage').value);
      await openFolderByName('softpix');
      await openFolderByName('html');
      await openFolderByName('Template_Pack_1.4.0');
    });

    it('a click selects a template, Ctrl+click adds another; the choice posts them all', async () => {
      mouse('click', entry('fileList', 'INFO_LEFT.html'));
      await page.waitFor(() => /INFO_LEFT\.html template selected/.test(el('browserMessage').textContent), 'selected');
      assert.equal(el('btnChooseTemplate').style.opacity, '1');
      mouse('click', entry('fileList', 'NAME_RIGHT.html'), { ctrlKey: true });
      await page.waitFor(() => /2 templates selected/.test(el('browserMessage').textContent), 'two selected');
      page.window.openSelectedFiles();
      assert.deepEqual(lastForm().fields, {
        curFolder: templatesRoot() + PACK,
        showFolder: PROJECT,
        templates: JSON.stringify(['INFO_LEFT.html', 'NAME_RIGHT.html']),
        command: 'addtemplates',
      });
      // What the server makes of it: both are added to the project.
      const before = spx.readProfile(PROJECT).templates.length;
      const res = await postForm(`${spx.baseUrl}/show/${PROJECT}/config`, lastForm().fields);
      assert.equal(res.status, 302);
      assert.equal(spx.readProfile(PROJECT).templates.length, before + 2);
    });

    it('Ctrl+click on a selected template unselects it; nothing selected posts nothing', async () => {
      mouse('click', entry('fileList', 'INFO_LEFT.html'));
      await page.waitFor(() => page.document.querySelectorAll('.selectedFile').length === 1, 'one selected');
      mouse('click', entry('fileList', 'INFO_LEFT.html'), { ctrlKey: true });
      await page.waitFor(() => page.document.querySelectorAll('.selectedFile').length === 0, 'none selected');
      assert.equal(el('btnChooseTemplate').style.opacity, '0.2');
      const forms = page.forms().length;
      page.window.openSelectedFiles();
      assert.equal(page.forms().length, forms);
      assert.equal(el('browserMessage').textContent, 'No templates selected!');
    });

    it('a double click on a template adds it at once', async () => {
      const forms = page.forms().length;
      mouse('dblclick', entry('fileList', 'BUMPER.html'));
      await page.waitFor(() => page.forms().length > forms, 'the post');
      assert.deepEqual(lastForm().fields, {
        curFolder: templatesRoot() + PACK,
        showFolder: PROJECT,
        templates: 'BUMPER.html', // the list of one, as a form field
        command: 'addtemplate',
        template: 'BUMPER.html',
      });
    });

    it('"all" selects every template, and again none', () => {
      const all = page.document.querySelectorAll('.filebrowser_file').length;
      page.window.toggleAll();
      assert.equal(page.document.querySelectorAll('.selectedFile').length, all);
      assert.equal(el('allToggle').textContent, el('allToggle').getAttribute('data-none-label'));
      page.window.toggleAll();
      assert.equal(page.document.querySelectorAll('.selectedFile').length, 0);
      assert.equal(el('allToggle').textContent, el('allToggle').getAttribute('data-all-label'));
    });

    it('the tabs switch between installed templates and the other sources', () => {
      page.window.AddTemplatesTab(3);
      assert.equal(el('tab3').style.display, 'flex');
      assert.equal(el('tab1').style.display, 'none');
      assert.ok(el('tabBtn3').classList.contains('tabSelected'));
      page.window.AddTemplatesTab(1);
      assert.equal(el('tab1').style.display, 'flex');
      assert.equal(el('tab3').style.display, 'none');
    });

    it('a browse answer without a folder is reported', () => {
      page.window.RenderFolder({});
      assert.match(el('messageSlider').textContent, /unknown folder/);
    });
  });

  describe('project buttons', () => {
    it('remove and re-import post the template, remove posts the extra', () => {
      const profile = spx.readProfile(PROJECT);
      page.window.removeTemplateIndex(1);
      assert.deepEqual(lastForm(), { action: 'config/removeTemplate', method: 'post', fields: { showFolder: PROJECT, TemplIndex: '1' } });
      page.window.removeExtraIndex(0);
      assert.deepEqual(lastForm(), { action: 'config/removeExtra', method: 'post', fields: { showFolder: PROJECT, ExtraIndex: '0' } });
      page.window.reimportTemplateIndex(0);
      const relpath = profile.templates[0].relpath;
      assert.deepEqual(lastForm().fields, {
        command: 'addtemplate',
        curFolder: relpath.slice(0, relpath.lastIndexOf('/')),
        template: relpath.slice(relpath.lastIndexOf('/') + 1),
        showFolder: PROJECT,
        replaceIndex: '0',
      });
    });

    it('adding an extra or a script posts it for the project', () => {
      page.window.addExtra('togglebutton');
      assert.equal(lastForm().fields.command, 'addshowextra');
      assert.equal(lastForm().fields.ftype, 'togglebutton');
      el('customscript').value = 'ExtraFunctions/demoFunctions.js';
      page.window.addShowScript();
      assert.deepEqual(
        [lastForm().fields.command, lastForm().fields.customscript, lastForm().fields.showFolder],
        ['addshowextrascript', 'ExtraFunctions/demoFunctions.js', PROJECT],
      );
    });

    it('the collapsible sections open and close', () => {
      const section = page.document.querySelector('.collapsible');
      section.click();
      assert.ok(section.classList.contains('active'));
      section.click();
      assert.ok(!section.classList.contains('active'));
    });
  });
});

describe('Template browser of an OGraf project', () => {
  let spx;
  let page;
  before(async () => {
    spx = await startServer();
    const folder = path.join(spx.dir, 'DATAROOT', 'GraphicsProject');
    fs.mkdirSync(path.join(folder, 'data'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'profile.json'), JSON.stringify({ projectFormat: 'OGRAF', templates: [], showExtras: { CustomControls: [] } }));
    page = await openPage(`${spx.baseUrl}/show/GraphicsProject/config`, {
      ready: (w) => w.document.getElementById('curfolder')?.textContent !== '',
    });
  });
  after(async () => {
    try {
      await page?.close();
    } finally {
      await spx?.stop();
    }
  });

  it('lists the OGraf manifests', async () => {
    page.window.openFolder(path.join(spx.dir, 'ASSETS', 'templates', 'softpix', 'ograf'), 'Template_Pack_1.4.0');
    await page.waitFor(() => /Template_Pack_1\.4\.0$/.test(page.document.getElementById('curfolder').textContent), 'the pack');
    const files = [...page.document.querySelectorAll('#fileList li')].map((li) => li.textContent);
    assert.ok(files.length > 0 && files.every((f) => f.endsWith('.ograf.json')), files.join());
  });
});

describe('Application settings page', () => {
  let spx;
  before(async () => {
    spx = await startServer();
  });
  after(async () => {
    await spx?.stop();
  });

  it('loads, shows the API address, and says what it cannot edit', async () => {
    const page = await openPage(`${spx.baseUrl}/config`);
    try {
      assert.equal(page.document.getElementById('apiLink').value, `${spx.baseUrl}/api/v1/`);
      const alerts = [];
      page.window.alert = (message) => alerts.push(message);
      page.window.notImplemented();
      assert.match(alerts[0], /modify config\.json manually/);
      await sleep(100);
    } finally {
      await page.close();
    }
  });
});
