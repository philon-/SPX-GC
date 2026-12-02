// The start page, the project list (/shows) and a project's rundown list
// (/show/<project>): what their buttons and dialogs do (static/js/spx_gc.js).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/spx-server');
const { openPage } = require('./helpers/page');

const PROJECT = 'MyFirstProject';

describe('List pages', () => {
  let spx;
  const pages = [];
  before(async () => {
    spx = await startServer();
  });
  after(async () => {
    const problems = [];
    for (const page of pages) await page.close().catch((e) => problems.push(e.message));
    await spx?.stop();
    if (problems.length) throw new Error(problems.join('\n'));
  });

  const open = async (urlPath) => {
    const page = await openPage(spx.baseUrl + urlPath, {
      beforeParse(window) {
        window.__opened = [];
        window.open = (...args) => window.__opened.push(args);
      },
    });
    pages.push(page);
    return page;
  };
  // Answers the page's dialogs (prompt, confirm) in turn, and records alerts.
  const dialogs = (page, answers = []) => {
    const asked = [];
    page.window.prompt = (message) => (asked.push(['prompt', message]), answers.shift());
    page.window.confirm = (message) => (asked.push(['confirm', message]), answers.shift());
    page.window.alert = (message) => asked.push(['alert', message]);
    return asked;
  };
  const choose = (page, value) => {
    const list = page.document.getElementById('lists');
    list.value = value;
    assert.equal(list.value, value, value + ' in the list');
  };
  const options = (page) => [...page.document.querySelectorAll('#lists option')].map((o) => o.textContent.trim());

  describe('start page', () => {
    it('the buttons go to the projects, the settings and the documentation', async () => {
      const home = await open('/');
      home.window.start();
      home.window.appconfig();
      assert.deepEqual(home.navigatedTo(), [`${spx.baseUrl}/shows`, `${spx.baseUrl}/config`]);
      home.window.help('intro');
      assert.equal(home.window.__opened[0][0], 'https://docs.spxgraphics.com/Welcome+to+SPX+Docs');
    });
  });

  describe('projects', () => {
    let page;
    before(async () => {
      // More than five projects: the list then has a filter.
      for (const name of ['News Morning', 'News Evening', 'Sports', 'Weather', 'Culture']) fs.mkdirSync(path.join(spx.dir, 'DATAROOT', name, 'data'), { recursive: true });
      page = await open('/shows');
    });

    it('the filter shows the projects with every typed word', () => {
      const filter = page.document.getElementById('projectFilter');
      filter.value = 'news';
      filter.dispatchEvent(new page.window.Event('keyup'));
      assert.deepEqual(options(page).sort(), ['News Evening', 'News Morning']);
      filter.value = 'news  eve';
      filter.dispatchEvent(new page.window.Event('keyup'));
      assert.deepEqual(options(page), ['News Evening']);
      filter.value = '';
      filter.dispatchEvent(new page.window.Event('keyup'));
      assert.ok(options(page).length >= 4);
    });

    it('a project opens its rundown list', () => {
      choose(page, 'Sports');
      page.window.eps();
      assert.equal(page.navigatedTo().at(-1), `${spx.baseUrl}/show/Sports`);
    });

    it('the add dialog posts the name and format of the new project', () => {
      const asked = dialogs(page);
      page.window.addshow('projectFormOverlay');
      assert.equal(page.document.getElementById('projectFormOverlay').style.display, 'block');
      page.document.getElementById('projectName').value = '  Weather  ';
      page.document.getElementById('formatOGRAF').checked = true;
      const forms = page.forms().length;
      page.document.getElementById('projectForm').requestSubmit();
      assert.deepEqual(page.forms().slice(forms).map((f) => f.fields), [{ foldername: 'Weather', format: 'OGRAF' }]);
      assert.deepEqual(asked, []);
    });

    it('the add dialog refuses a name that cannot be a folder', () => {
      const asked = dialogs(page);
      page.window.addshow('projectFormOverlay');
      page.document.getElementById('projectName').value = 'a/b';
      const forms = page.forms().length;
      page.document.getElementById('projectForm').requestSubmit();
      assert.equal(page.forms().length, forms, 'not posted');
      assert.match(asked[0][1], /valid folder name/);
    });

    it('opening the add dialog again does not post the project twice', () => {
      page.window.addshow('projectFormOverlay');
      page.document.getElementById('cancelForm').click();
      assert.equal(page.document.getElementById('projectFormOverlay').style.display, 'none');
      page.window.addshow('projectFormOverlay');
      page.document.getElementById('projectName').value = 'Once';
      const forms = page.forms().length;
      page.document.getElementById('projectForm').requestSubmit();
      assert.equal(page.forms().length, forms + 1);
    });

    it('delete asks first, deletes the project and reloads the list', async () => {
      choose(page, 'News Morning');
      dialogs(page, [false]);
      page.window.delshow();
      assert.ok(fs.existsSync(path.join(spx.dir, 'DATAROOT', 'News Morning')), 'kept when not confirmed');
      const asked = dialogs(page, [true]);
      page.window.delshow();
      await page.waitFor(() => page.navigatedTo().at(-1) === `${spx.baseUrl}/shows`, 'the reload');
      assert.equal(fs.existsSync(path.join(spx.dir, 'DATAROOT', 'News Morning')), false);
      assert.match(asked[0][1], /News Morning/);
    });
  });

  describe("a project's rundowns", () => {
    let page;
    const rundownFile = (name) => spx.rundownFile(PROJECT, name);
    before(async () => {
      page = await open(`/show/${PROJECT}`);
    });

    it('open, settings and the project gear go where they should', () => {
      choose(page, 'MyFirstRundown');
      page.window.cas();
      page.window.cfg();
      page.window.projectSettings();
      assert.deepEqual(page.navigatedTo(), [
        `${spx.baseUrl}/gc/${PROJECT}/MyFirstRundown`,
        `${spx.baseUrl}/show/${PROJECT}/config`,
        `${spx.baseUrl}/show/${PROJECT}/config`,
      ]);
    });

    it('the add dialog posts the name of the new rundown', () => {
      dialogs(page);
      page.window.add('rundownFormOverlay');
      page.document.getElementById('cancelForm').click();
      assert.equal(page.document.getElementById('rundownFormOverlay').style.display, 'none');
      page.window.add('rundownFormOverlay');
      page.document.getElementById('rundownName').value = 'Late show';
      const forms = page.forms().length;
      page.document.getElementById('rundownForm').requestSubmit();
      assert.deepEqual(page.forms().slice(forms).map((f) => f.fields), [{ filebasename: 'Late show' }]);
    });

    it('duplicate copies the rundown, then reloads the list', async () => {
      choose(page, 'MyFirstRundown');
      const before = page.navigatedTo().length;
      page.window.duplicateRundown();
      await page.waitFor(() => page.navigatedTo().length > before, 'the reload');
      assert.ok(fs.existsSync(rundownFile('MyFirstRundown copy')), 'copied before the reload');
      assert.equal(page.navigatedTo().at(-1), `${spx.baseUrl}/show/${PROJECT}`);
    });

    it('rename asks for a valid name, renames the file, then reloads the list', async () => {
      choose(page, 'MySecondRundown');
      const asked = dialogs(page, ['bad:name', ' Renamed second ']);
      const before = page.navigatedTo().length;
      page.window.renameRundown();
      await page.waitFor(() => page.navigatedTo().length > before, 'the reload');
      assert.ok(fs.existsSync(rundownFile('Renamed second')), 'renamed before the reload');
      assert.equal(fs.existsSync(rundownFile('MySecondRundown')), false);
      assert.deepEqual(asked.map(([kind]) => kind), ['prompt', 'alert', 'prompt']);
    });

    it('cancelling the rename changes nothing', async () => {
      choose(page, 'MyFirstRundown');
      dialogs(page, [null]);
      const before = page.navigatedTo().length;
      page.window.renameRundown();
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(page.navigatedTo().length, before);
      assert.ok(fs.existsSync(rundownFile('MyFirstRundown')));
      assert.deepEqual(page.pageErrors(), []);
    });

    it('delete asks first, deletes the rundown and reloads the list', async () => {
      page = await open(`/show/${PROJECT}`); // the list as reloaded
      choose(page, 'MyFirstRundown copy');
      dialogs(page, [true]);
      const before = page.navigatedTo().length;
      page.window.del();
      await page.waitFor(() => page.navigatedTo().length > before, 'the reload');
      assert.equal(fs.existsSync(rundownFile('MyFirstRundown copy')), false);
    });

    it('a failed delete is reported', async () => {
      page = await open(`/show/${PROJECT}`);
      const option = page.document.createElement('option');
      option.textContent = 'NoSuchRundown';
      page.document.getElementById('lists').appendChild(option);
      choose(page, 'NoSuchRundown');
      const asked = dialogs(page, [true]);
      const before = page.navigatedTo().length;
      page.window.del();
      await page.waitFor(() => page.navigatedTo().length > before, 'the reload');
      assert.match(asked.find(([kind]) => kind === 'alert')[1], /Could not delete "NoSuchRundown"/);
    });
  });
});
