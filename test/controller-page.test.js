// The controller page's own code (static/js/spx_gc.js): keyboard
// shortcuts, the item buttons, the settings toggles, menus and the
// messages the page reacts to. Each test drives the real page in jsdom and
// checks what reaches the server (the rundown file, config.json, the
// messages sent to renderers).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { io } = require('socket.io-client');
const { startServer, sleep } = require('./helpers/spx-server');
const { openPage } = require('./helpers/page');
const { post, postForm } = require('./helpers/http');
const { itemById, fieldValue } = require('./helpers/rundown');

const PROJECT = 'MyFirstProject';
const RUNDOWN = 'MyFirstRundown';
const INFO_LEFT = '1773083297691'; // web layer 4, out manual
const NAME_LEFT = '1773083297693'; // web layer 3, out manual
const TWO_STEPS = '1773083297697'; // TITLE_2_STEPS, 2 steps

// Opens the controller of `rundown`, ready when its rows are shown and it
// has finished its start-up (spxInit()).
function openController(spx, rundown = RUNDOWN, query = '') {
  return openPage(`${spx.baseUrl}/gc/${PROJECT}/${rundown}${query}`, {
    ready: (w) => w.socket?.connected && w.document.querySelector('.itemrow') && w.eval('APPSTATE') === 'DEFAULT',
    // The preview renderer frame is not needed here (see helpers/controller.js).
    stubs: { '/renderer': '<!doctype html><html><body></body></html>' },
    beforeParse(window) {
      const waiting = function localRendererLoaded() {
        const call = () => (window.localRendererLoaded !== waiting ? window.localRendererLoaded() : window.setTimeout(call, 50));
        call();
      };
      window.localRendererLoaded = waiting;
      // Windows the page opens, and text it copies to the clipboard.
      window.__opened = [];
      window.open = (...args) => window.__opened.push(args);
      window.__copied = [];
      window.document.execCommand = (command) => {
        if (command === 'copy') window.__copied.push(window.document.querySelector('body > input:last-of-type')?.value);
        return true;
      };
    },
  });
}

// Values made in the page (its own Array and Object) as plain ones.
const plain = (value) => JSON.parse(JSON.stringify(value));

function key(page, keyCode, init = {}) {
  const event = new page.window.KeyboardEvent('keydown', { keyCode, which: keyCode, bubbles: true, cancelable: true, ...init });
  page.document.dispatchEvent(event);
  return event;
}

const row = (page, itemID) => page.document.querySelector(`.itemrow[data-spx-epoch="${itemID}"]`);
const focused = (page) => page.document.querySelector('.itemrow.inFocus')?.getAttribute('data-spx-epoch');
const focus = (page, itemID) => page.window.focusRow(row(page, itemID));
const slider = (page) => page.document.getElementById('messageSlider').textContent;

describe('Controller page', () => {
  let spx;
  let gc;
  before(async () => {
    // Opening folders would start a file manager on this machine.
    spx = await startServer({ general: { disableOpenFolderCommand: true, disableSeveralControllersWarning: false } });
    gc = await openController(spx);
  });
  after(async () => {
    try {
      await gc?.close();
    } finally {
      await spx?.stop();
    }
  });

  const fileItem = (itemID, rundown = RUNDOWN) => itemById(spx.readRundown(PROJECT, rundown), itemID);
  const ids = (rundown = RUNDOWN) => spx.readRundown(PROJECT, rundown).templates.map((t) => t.itemID);
  const pageRows = (page = gc) => [...page.document.querySelectorAll('.itemrow')].map((r) => r.getAttribute('data-spx-epoch'));

  describe('keyboard', () => {
    it('up and down move the focus between items, and stop at the ends', () => {
      const order = pageRows();
      focus(gc, order[0]);
      key(gc, 40);
      assert.equal(focused(gc), order[1]);
      key(gc, 38);
      key(gc, 38);
      assert.equal(focused(gc), order[0], 'stays at the top');
      focus(gc, order.at(-1));
      key(gc, 40);
      assert.equal(focused(gc), order.at(-1), 'stays at the bottom');
    });

    it('Enter opens the focused item for editing; typing marks it changed; Enter saves it', async () => {
      focus(gc, NAME_LEFT);
      const item = row(gc, NAME_LEFT);
      key(gc, 13);
      assert.equal(item.querySelector('#Expanded').style.display, 'block');
      assert.equal(gc.window.eval('APPSTATE'), 'EDITING');
      item.querySelector('[data-update="f0"]').value = 'Typed in the editor';
      key(gc, 65); // "a"
      assert.equal(item.getAttribute('data-spx-changed'), 'true');
      key(gc, 13);
      await gc.waitFor(() => fieldValue(fileItem(NAME_LEFT)) === 'Typed in the editor', 'the saved field');
      await gc.waitFor(() => item.querySelector('#Expanded').style.display === 'none', 'the editor closed');
      assert.equal(gc.window.eval('APPSTATE'), 'DEFAULT');
    });

    it('Space plays the focused item and stops it again', async () => {
      focus(gc, NAME_LEFT);
      const sent = spx.listener.record('SPXMessage2Client');
      key(gc, 32);
      await gc.waitFor(() => fileItem(NAME_LEFT).onair === 'true', 'on air');
      assert.equal(row(gc, NAME_LEFT).getAttribute('data-spx-onair'), 'true');
      key(gc, 32);
      await gc.waitFor(() => fileItem(NAME_LEFT).onair === 'false', 'off air');
      const commands = sent.messages().filter((m) => m.webplayout === '3' && m.playmode !== 'preview').map((m) => m.spxcmd);
      assert.deepEqual(commands, ['playTemplate', 'stopTemplate']);
    });

    it('Space continues an item that has steps left, Shift+Space stops it', async () => {
      focus(gc, TWO_STEPS);
      const sent = spx.listener.record('SPXMessage2Client');
      key(gc, 32);
      await gc.waitFor(() => fileItem(TWO_STEPS).onair === 'true', 'on air');
      key(gc, 32);
      await gc.waitFor(() => sent.messages().some((m) => m.spxcmd === 'nextTemplate'), 'next');
      key(gc, 32, { shiftKey: true });
      await gc.waitFor(() => fileItem(TWO_STEPS).onair === 'false', 'off air');
      assert.deepEqual(
        sent.messages().filter((m) => m.relpath?.includes('TITLE_2_STEPS') && m.playmode !== 'preview').map((m) => m.spxcmd),
        ['playTemplate', 'nextTemplate', 'stopTemplate'],
      );
    });

    it('F5 sends the focused item\'s current fields as an update', async () => {
      focus(gc, NAME_LEFT);
      row(gc, NAME_LEFT).querySelector('[data-update="f1"]').value = 'Updated title';
      const update = spx.listener.next('SPXMessage2Client', (m) => m.spxcmd === 'updateTemplate');
      const event = key(gc, 116);
      assert.equal(event.defaultPrevented, true, 'the page is not reloaded');
      const sent = await update;
      assert.equal(sent.webplayout, '3');
      assert.ok(sent.fields.some((f) => f.f1 === 'Updated title'), JSON.stringify(sent.fields));
    });

    it('Ctrl+D duplicates the focused item, after it', async () => {
      focus(gc, INFO_LEFT);
      const before = ids();
      key(gc, 68, { ctrlKey: true });
      await gc.waitFor(() => ids().length === before.length + 1, 'the copy saved');
      const after = ids();
      const copy = after[after.indexOf(INFO_LEFT) + 1];
      assert.ok(!before.includes(copy));
      assert.deepEqual(plain(fileItem(copy).DataFields), plain(fileItem(INFO_LEFT).DataFields));
      assert.equal(fileItem(copy).onair, 'false');
      assert.equal(row(gc, INFO_LEFT).nextElementSibling.getAttribute('data-spx-epoch'), copy, 'in the page too');
      assert.equal(focused(gc), copy, 'the copy is focused');
    });

    it('Esc stops every item of the rundown', async () => {
      focus(gc, NAME_LEFT);
      key(gc, 32);
      await gc.waitFor(() => fileItem(NAME_LEFT).onair === 'true', 'on air');
      const sent = spx.listener.record('SPXMessage2Client');
      key(gc, 27);
      await gc.waitFor(() => sent.messages().filter((m) => m.spxcmd === 'stopTemplate').length >= 2, 'stops');
      await gc.waitFor(() => fileItem(NAME_LEFT).onair === 'false', 'off air');
      assert.ok([...gc.document.querySelectorAll('.itemrow')].every((r) => r.getAttribute('data-spx-onair') !== 'true'));
    });

    it('CapsLock shows the item IDs, and hides them again', () => {
      const overlays = () => [...gc.document.querySelectorAll('.itemrow .utilityOverlay')];
      key(gc, 20, { modifierCapsLock: true });
      assert.ok(overlays().every((o) => !o.classList.contains('hidden')));
      key(gc, 20, { modifierCapsLock: false });
      assert.ok(overlays().every((o) => o.classList.contains('hidden')));
    });

    it('F1 opens the help overlay', () => {
      const event = key(gc, 112);
      assert.equal(event.defaultPrevented, true);
      assert.equal(gc.document.getElementById('overlayHelp').style.display, 'block');
      gc.window.ModalOff('overlayHelp');
      assert.equal(gc.document.getElementById('overlayHelp').style.display, 'none');
    });
  });

  describe('item buttons', () => {
    // Clicks the item's control whose onclick calls `onclick`.
    const button = (itemID, onclick) => {
      const control = [...row(gc, itemID).querySelectorAll('[onclick]')].find((b) => b.getAttribute('onclick').includes(onclick));
      return { click: () => control.dispatchEvent(new gc.window.MouseEvent('click', { bubbles: true, cancelable: true })) };
    };

    it('the duplicate button copies the item', async () => {
      const before = ids();
      button(NAME_LEFT, 'duplicateRundownItem').click();
      await gc.waitFor(() => ids().length === before.length + 1, 'the copy saved');
      const copy = ids()[ids().indexOf(NAME_LEFT) + 1];
      assert.equal(fileItem(copy).relpath, fileItem(NAME_LEFT).relpath);
    });

    it('the delete button removes the item from the page and the file', async () => {
      const victim = ids()[ids().indexOf(NAME_LEFT) + 1]; // the copy made above
      button(victim, 'removeItemFromRundown').click();
      assert.equal(row(gc, victim), null, 'gone from the page');
      await gc.waitFor(() => !ids().includes(victim), 'removed from the file');
      // The remaining forms are numbered in their new order (for sorting).
      const forms = [...gc.document.querySelectorAll('.itemrow form')].map((f) => f.name);
      assert.deepEqual(forms, forms.map((_, i) => `templates[${i}]`));
    });

    it('the copy buttons copy the item ID or its API commands', () => {
      const host = spx.baseUrl;
      gc.window.__copied.length = 0;
      for (const kind of ['', 'play', 'stop', 'continue']) gc.window.copyItemID(NAME_LEFT, kind);
      assert.deepEqual(plain(gc.window.__copied), [
        NAME_LEFT,
        `${host}/api/v1/item/play/${NAME_LEFT}`,
        `${host}/api/v1/item/stop/${NAME_LEFT}`,
        `${host}/api/v1/item/continue/${NAME_LEFT}`,
      ]);
      assert.match(slider(gc), /Copied API continue command to clipboard/);
    });

    it('export as CSV writes the item to ASSETS/csv and asks to show the folder', async () => {
      const requested = [];
      const ajaxget = gc.window.AJAXGET;
      gc.window.AJAXGET = (url) => (requested.push(url), ajaxget(url));
      try {
        const csvFolder = path.join(spx.dir, 'ASSETS', 'csv');
        const before = fs.existsSync(csvFolder) ? fs.readdirSync(csvFolder) : [];
        button(NAME_LEFT, 'exportItemAsCSV').click();
        await gc.waitFor(() => fs.existsSync(csvFolder) && fs.readdirSync(csvFolder).length > before.length, 'the CSV file');
        assert.deepEqual(requested, ['/api/openFileFolder?openFolderOnly=csv']);
        assert.match(slider(gc), /CSV file generated/);
      } finally {
        gc.window.AJAXGET = ajaxget;
      }
    });

    it("the folder button asks to show the template's folder", async () => {
      const requested = [];
      const ajaxget = gc.window.AJAXGET;
      gc.window.AJAXGET = (url) => (requested.push(url), ajaxget(url));
      try {
        gc.window.openRelpathFolder(row(gc, NAME_LEFT));
        assert.deepEqual(requested, ['/api/openFileFolder?file=' + fileItem(NAME_LEFT).relpath]);
        // Opening folders is turned off in this server's config.
        assert.equal(await gc.window.AJAXGET(requested[0]), false);
      } finally {
        gc.window.AJAXGET = ajaxget;
      }
    });

    it("the item's update button sends its fields as an update", async () => {
      const update = spx.listener.next('SPXMessage2Client', (m) => m.spxcmd === 'updateTemplate' && m.webplayout === '4');
      button(INFO_LEFT, 'updateItem(this').click();
      await update;
    });

    it('stopping from an extension (continueUpdateStop) stops the item', async () => {
      focus(gc, NAME_LEFT);
      key(gc, 32);
      await gc.waitFor(() => fileItem(NAME_LEFT).onair === 'true', 'on air');
      gc.window.continueUpdateStop('stop');
      await gc.waitFor(() => fileItem(NAME_LEFT).onair === 'false', 'off air');
      for (const command of ['continue', 'update', 'nonsense']) gc.window.continueUpdateStop(command, row(gc, NAME_LEFT));
      assert.ok(gc.logs.some((l) => /Unknown command \[nonsense\]/.test(l)));
    });

    it('adding templates posts the form the server expects', () => {
      const forms = gc.forms().length;
      gc.window.addAllTemplatesToRundown();
      gc.window.addSelectedTemplate(2);
      const [all, one] = gc.forms().slice(forms);
      const datafile = spx.rundownFile(PROJECT, RUNDOWN);
      assert.deepEqual(plain(all), {
        action: '',
        method: 'post',
        fields: { command: 'addAllItemsToRundown', foldername: PROJECT, listname: RUNDOWN, datafile },
      });
      assert.deepEqual(plain(one.fields), { command: 'addItemToRundown', foldername: PROJECT, listname: RUNDOWN, datafile, templateindex: '2' });
    });

    it('dragging items into a new order saves the order', async () => {
      const list = gc.document.getElementById('itemList');
      const rows = [...list.querySelectorAll('.itemrow')];
      list.insertBefore(rows.at(-1), rows[0]); // as Sortable leaves the DOM
      gc.window.SaveNewSortOrder(); // what Sortable's onEnd calls
      const expected = pageRows();
      await gc.waitFor(() => JSON.stringify(ids()) === JSON.stringify(expected), 'the new order saved');
    });
  });

  describe('settings toggles', () => {
    const toggle = (id) => gc.document.getElementById(id);
    const config = () => spx.readConfig().general;

    it('autoplay saves the setting and shows it', async () => {
      const box = toggle('toggleAutoplaySwitch').parentElement.querySelector('input');
      box.checked = !box.checked; // what a click does before the handler runs
      gc.window.toggleAutoplay(box, 'toggleAutoplaySwitch');
      await gc.waitFor(() => String(config().autoplayLocalRenderer) === String(box.checked), 'saved');
      assert.equal(toggle('toggleAutoplaySwitch').innerText, box.checked ? 'YES' : 'NO');
    });

    it('turning the local renderer off empties the preview and says so; on brings it back', async () => {
      const box = toggle('toggleLRender').parentElement.querySelector('input');
      box.checked = true;
      gc.window.toggleLRendererHandler(box, 'toggleLRender');
      await gc.waitFor(() => String(config().disableLocalRenderer) === 'true', 'saved');
      assert.equal(toggle('previewIF').getAttribute('src'), '/templates/empty.html');
      assert.equal(toggle('LocalRendererDisabledNotification').style.opacity, '1');
      box.checked = false;
      gc.window.toggleLRendererHandler(box, 'toggleLRender');
      await gc.waitFor(() => String(config().disableLocalRenderer) === 'false', 'saved');
      assert.equal(toggle('previewIF').getAttribute('src'), '/renderer');
      assert.equal(toggle('LocalRendererDisabledNotification').style.opacity, '0');
    });

    it('the program window toggle opens a popup renderer and closes it again', async () => {
      const box = toggle('toggleRendererWindowProgram');
      gc.window.__opened.length = 0;
      box.checked = true;
      gc.window.toggleSwitchHandler(box, 'toggle1', 'program');
      assert.equal(gc.window.__opened[0][0], '/renderwindow/program');
      assert.equal(toggle('toggle1').innerText, 'ON');
      await gc.waitFor(() => config().renderer === 'popup', 'renderer: popup');
      assert.equal(toggle('previewBG').style.display, 'none');

      const close = spx.listener.next('SPXMessage2Client', (m) => m.spxcmd === 'closeprogram');
      box.checked = false;
      gc.window.toggleSwitchHandler(box, 'toggle1', 'program');
      await close;
      assert.equal(toggle('toggle1').innerText, 'OFF');
      await gc.waitFor(() => config().renderer === 'normal', 'renderer: normal');
      assert.equal(toggle('previewIF').getAttribute('src'), '/renderer');
    });

    it('the preview window toggle opens and closes the preview popup', async () => {
      const box = toggle('toggleRendererWindowPreview');
      gc.window.__opened.length = 0;
      box.checked = true;
      gc.window.toggleSwitchHandler(box, 'toggle2', 'preview');
      assert.equal(gc.window.__opened[0][0], '/renderwindow/preview');
      const close = spx.listener.next('SPXMessage2Client', (m) => m.spxcmd === 'closepreview');
      box.checked = false;
      gc.window.toggleSwitchHandler(box, 'toggle2', 'preview');
      await close;
    });

    it('a program window that is closed turns the toggle off and brings the inline renderer back', async () => {
      toggle('toggleRendererWindowProgram').checked = true;
      // The popup renderer identifies itself, then its window is closed.
      const popup = io(spx.baseUrl, { transports: ['websocket'], reconnection: false });
      await new Promise((resolve) => popup.once('connect', resolve));
      popup.emit('SPXMessage2Server', { spxcmd: 'identifyClient', name: 'SPX_PROGRAM' });
      await sleep(200);
      popup.close();
      await gc.waitFor(() => !toggle('toggleRendererWindowProgram').checked, 'the toggle off');
      await gc.waitFor(() => config().renderer === 'normal', 'renderer: normal');
    });
  });

  describe('menus, links and helpers', () => {
    it('help opens the documentation page of a section', () => {
      gc.window.__opened.length = 0;
      gc.window.help('projects');
      gc.window.help('ograf');
      gc.window.help('no such section');
      assert.deepEqual(plain(gc.window.__opened.map(([url]) => url)), [
        'https://docs.spxgraphics.com/Documentation/Server/Content+Management#Projects',
        'https://docs.spxgraphics.com/Documentation/Graphic+Templates/Formats/OGraf',
        'https://docs.spxgraphics.com/Welcome+to+SPX+Docs/',
      ]);
    });

    it('opens the light mode panel and the renderer windows', () => {
      gc.window.__opened.length = 0;
      gc.window.openLightModePanel();
      gc.window.spx_system('openWebRenderer');
      gc.window.spx_system('OPENWEBRENDERER_SCALABLE');
      assert.deepEqual(plain(gc.window.__opened.map(([url]) => url)), [
        `${spx.baseUrl}/gc/${PROJECT}/${RUNDOWN}/light`,
        '/renderer',
        '/renderer/scalable',
      ]);
    });

    it('copies the renderer addresses', () => {
      gc.window.__copied.length = 0;
      gc.window.copyRendererUrl();
      gc.window.copyRendererUrl(true);
      assert.deepEqual(plain(gc.window.__copied), [`${spx.baseUrl}/renderer/`, `${spx.baseUrl}/renderer?preview=true`]);
      assert.match(slider(gc), /Copied URL to clipboard/);
    });

    it('system commands go to the server; restart dims the page and reloads it', async () => {
      const requested = [];
      const ajaxget = gc.window.AJAXGET;
      gc.window.AJAXGET = (url) => (requested.push(url), Promise.resolve(true)); // a restart would stop the test server
      try {
        const reloads = gc.navigations();
        gc.window.spx_system('checkConnections', 'OVERLAY');
        gc.window.spx_system('openDataFolder');
        gc.window.spx_system('restartServer');
        gc.window.spx_system('nonsense');
        assert.deepEqual(requested.map((u) => JSON.parse(decodeURIComponent(u.replace('/CCG/system/', '')))), [
          { command: 'CHECKCONNECTIONS', server: 'OVERLAY' },
          { command: 'DATAFOLDER' },
          { command: 'RESTARTSERVER', reloadPage: true },
        ]);
        assert.ok(gc.logs.some((l) => /Unknown spx_system identifer: nonsense/.test(l)));
        await gc.waitFor(() => gc.navigations() > reloads, 'the reload');
      } finally {
        gc.window.AJAXGET = ajaxget;
      }
    });

    it('clearing the channels clears every renderer', async () => {
      const clear = spx.listener.next('SPXMessage2Client', (m) => m.spxcmd === 'clearAllLayers');
      gc.window.clearUsedChannels();
      await clear;
    });

    it('a sound played on the server is answered in the status bar', async () => {
      const answer = await gc.window.ajaxpost('/gc/playaudio/', { sound: 'beep.wav', info: 'test' });
      assert.equal(answer, 'Playaudio command processed.');
      gc.window.playServerAudio('beep.wav', 'from the test');
      await gc.waitFor(() => gc.document.getElementById('statusbar').innerText === 'Playaudio command processed.', 'the answer');
    });

    it('e() stays the element helper after tips and server indicators', async () => {
      gc.window.tip('A tip'); // as an extension may call it, outside an event
      const socket = io(spx.baseUrl, { transports: ['websocket'], reconnection: false });
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.emit('SPXWebRendererMessage', { spxcmd: 'updateServerIndicator', indicator: 'statusbar', color: 'blue' });
      await gc.waitFor(() => gc.document.getElementById('statusbar').style.color === 'blue', 'the indicator');
      socket.close();
      assert.equal(typeof gc.window.e, 'function');
      assert.equal(gc.window.e('statusbar'), gc.document.getElementById('statusbar'));
    });

    it('hover tips show in the status bar and the toggle info', () => {
      const withHover = (root, text) => [...root.querySelectorAll('[onmouseover]')].find((el) => el.getAttribute('onmouseover').includes(text));
      const autoplay = withHover(gc.document, "toggleTip('toggleInfo1'");
      autoplay.dispatchEvent(new gc.window.MouseEvent('mouseover', { bubbles: true }));
      assert.equal(gc.document.getElementById('toggleInfo1').innerText, autoplay.getAttribute('data-toggleText'));
      const play = withHover(row(gc, NAME_LEFT), "tip('Copy ItemID");
      play.dispatchEvent(new gc.window.MouseEvent('mouseover', { bubbles: true }));
      assert.equal(gc.document.getElementById('statusbar').innerText, `Copy ItemID [${NAME_LEFT}]`);
    });

    it('the template picker and the import dialog open and close', () => {
      const shown = (id) => gc.document.getElementById(id).style.display;
      gc.window.ModalOn('overlayTemplatePicker');
      assert.equal(shown('overlayTemplatePicker'), 'block');
      gc.window.openImportDialog();
      assert.equal(shown('overlayTemplatePicker'), 'none');
      assert.equal(shown('filebrowserModal'), 'block');
      gc.window.ModalOff('filebrowserModal');
      assert.equal(shown('filebrowserModal'), 'none');
    });

    it('the template picker can be dragged by its header', () => {
      const dialog = gc.document.getElementById('dialog');
      const header = gc.document.getElementById('dialogHeaderBar');
      const mouse = (type, target, x, y) => target.dispatchEvent(new gc.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      mouse('mousedown', header, 100, 100);
      mouse('mousemove', gc.document, 130, 150);
      assert.equal(dialog.style.top, '50px');
      assert.equal(dialog.style.left, '30px');
      mouse('mouseup', gc.document, 130, 150);
      mouse('mousemove', gc.document, 500, 500);
      assert.equal(dialog.style.top, '50px', 'not moved after the button is released');
    });

    it('appendSpxApiKey adds the API key of the address or the browser to requests', async () => {
      assert.deepEqual(plain(await gc.window.appendSpxApiKey({ a: 1 })), { a: 1 }, 'no key: unchanged');
      gc.window.localStorage.setItem('spxApiKey', 'stored-key');
      try {
        assert.deepEqual(plain(await gc.window.appendSpxApiKey({ a: 1 })), { a: 1, apikey: 'stored-key' });
        assert.equal(await gc.window.appendSpxApiKey('/api/v1/x'), '/api/v1/x?apikey=stored-key');
        assert.equal(await gc.window.appendSpxApiKey('/api/v1/x?y=1'), '/api/v1/x?y=1&apikey=stored-key');
      } finally {
        gc.window.localStorage.removeItem('spxApiKey');
      }
    });
  });

  describe('messages from the server', () => {
    const relay = async (data) => {
      const socket = io(spx.baseUrl, { transports: ['websocket'], reconnection: false });
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.emit('SPXWebRendererMessage', data);
      await sleep(100);
      socket.close();
    };

    // SPX versions with the invokeExtensionFunction API send these to the
    // extension pages, which load spx_gc.js for it.
    it('an extension function is called by name; a missing one is reported', async () => {
      const handler = gc.window.socket.listeners('SPXMessage2Extension')[0];
      gc.window.extensionProbe = (params) => (gc.window.__extension = params);
      handler({ function: 'extensionProbe', params: 'hello' });
      assert.equal(gc.window.__extension, 'hello');
      handler({ function: 'noSuchExtensionFunction', params: 'x' });
      const reported = gc.logs.findIndex((l) => /Function not found in extension \[noSuchExtensionFunction\]/.test(l));
      assert.ok(reported > -1);
      gc.logs.splice(reported, 1); // expected; not a page error
    });

    it('status text, server indicators and message slider messages are shown', async () => {
      await relay({ spxcmd: 'updateStatusText', status: 'From an extension' });
      await gc.waitFor(() => gc.document.getElementById('statusbar').innerText === 'From an extension', 'the status');
      const indicator = gc.document.querySelector('[id]');
      indicator.id = 'probeIndicator';
      await relay({ spxcmd: 'updateServerIndicator', indicator: 'probeIndicator', color: 'red' });
      await gc.waitFor(() => indicator.style.color === 'red', 'the indicator color');
      await relay({ spxcmd: 'showMessageSlider', msg: 'Hello from the server', type: 'warn' });
      await gc.waitFor(() => /Hello from the server/.test(slider(gc)), 'the slider');
    });

    it('the rundown load API opens that rundown', async () => {
      const before = gc.navigatedTo().length;
      assert.equal((await fetch(`${spx.baseUrl}/api/v1/rundown/load?file=${PROJECT}/MySecondRundown`)).status, 200);
      await gc.waitFor(() => gc.navigatedTo().length > before, 'the rundown');
      assert.equal(gc.navigatedTo().at(-1), `${spx.baseUrl}/gc/${PROJECT}/MySecondRundown`);
    });

    it('a second controller is announced, and the notice goes when it closes', async () => {
      const notice = gc.document.getElementById('severalDetected');
      const second = await openController(spx);
      try {
        await gc.waitFor(() => notice.style.display === 'flex', 'the notice');
      } finally {
        await second.close();
      }
      await gc.waitFor(() => notice.style.display === 'none', 'the notice gone');
    });

    it('a controller that names itself late is counted too', async () => {
      const notice = gc.document.getElementById('severalDetected');
      const late = io(spx.baseUrl, { transports: ['websocket'], reconnection: false });
      try {
        await new Promise((resolve) => late.once('connect', resolve));
        await sleep(300); // long after it connected: a slow page
        assert.notEqual(notice.style.display, 'flex', 'not a controller yet');
        late.emit('SPXMessage2Server', { spxcmd: 'identifyClient', name: 'SPX_CONTROLLER' });
        await gc.waitFor(() => notice.style.display === 'flex', 'the notice');
      } finally {
        late.close();
      }
      await gc.waitFor(() => notice.style.display === 'none', 'the notice gone');
    });

    it('losing the server connection is shown and the page stops taking clicks', async () => {
      const page = await openController(spx);
      try {
        page.window.socket.disconnect();
        await page.waitFor(() => /Disconnected from SPX server/.test(slider(page)), 'the message');
        assert.equal(page.document.body.style.pointerEvents, 'none');
        assert.equal(page.document.getElementById('logo').src, page.document.getElementById('logo_off').src);
      } finally {
        await page.close();
      }
    });
  });

  describe('CSV import dialog', () => {
    let page;
    let csvFile;
    before(async () => {
      // An item exported as CSV: the file the dialog then imports.
      const res = await post(`${spx.baseUrl}/api/exportCSVfile`, { foldername: PROJECT, datafile: RUNDOWN, itemID: NAME_LEFT });
      csvFile = path.basename((await res.text()).replace('Generated file ', '').trim());
      fs.mkdirSync(path.join(spx.dir, 'ASSETS', 'csv', 'archive'), { recursive: true });
      page = await openController(spx);
    });
    after(async () => {
      await page?.close();
    });

    const el = (id) => page.document.getElementById(id);
    const names = (list) => [...el(list).querySelectorAll('li')].map((li) => li.textContent);
    const entry = (list, name) => [...el(list).querySelectorAll('li > span')].find((s) => s.textContent === name);
    const mouse = (type, target, init = {}) => target.dispatchEvent(new page.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
    // As the server shows them: its folder with symlinks resolved (macOS /var).
    const assets = () => path.join(fs.realpathSync(spx.dir), 'ASSETS').split(path.sep).join('/');
    const csvFolder = () => assets() + '/csv';

    it('lists the CSV files of ASSETS/csv', () => {
      page.window.openImportDialog();
      assert.equal(el('filebrowserModal').style.display, 'block');
      assert.equal(el('curfolder').textContent, csvFolder());
      assert.ok(names('fileList').includes(csvFile), names('fileList').join());
      assert.ok(names('fileList').every((f) => f.toLowerCase().endsWith('.csv')), 'CSV files only');
      assert.deepEqual(names('folderList'), ['archive']);
    });

    it('moves into a folder and back', async () => {
      mouse('dblclick', entry('folderList', 'archive'));
      await page.waitFor(() => el('curfolder').textContent === csvFolder() + '/archive', 'the folder');
      assert.deepEqual(names('fileList'), []);
      page.window.goUp();
      await page.waitFor(() => el('curfolder').textContent === csvFolder(), 'back up');
      page.window.goHome();
      await page.waitFor(() => el('curfolder').textContent === assets(), 'ASSETS');
      mouse('dblclick', entry('folderList', 'csv'));
      await page.waitFor(() => el('curfolder').textContent === csvFolder(), 'the csv folder');
    });

    it('a selected file is imported into the open rundown', async () => {
      mouse('click', entry('fileList', csvFile));
      await page.waitFor(() => page.document.querySelector('.selectedFile'), 'selected');
      assert.equal(el('browserMessage').textContent, csvFile);
      const forms = page.forms().length;
      page.window.openSelectedCSVFile();
      const [form] = page.forms().slice(forms);
      assert.deepEqual(form.fields, {
        command: 'importCSVdata',
        foldername: PROJECT,
        filebasename: RUNDOWN,
        curFolder: csvFolder(),
        RundownFile: spx.rundownFile(PROJECT, RUNDOWN),
        importFile: csvFile,
      });
      const before = ids().length;
      const res = await postForm(`${spx.baseUrl}/gc/${PROJECT}/${RUNDOWN}/`, form.fields);
      assert.equal(res.status, 302);
      assert.ok(ids().length > before, 'items added');
    });

    it('a double click imports the file at once', async () => {
      const forms = page.forms().length;
      mouse('dblclick', entry('fileList', csvFile));
      await page.waitFor(() => page.forms().length > forms, 'the import');
      assert.equal(page.forms().at(-1).fields.importFile, csvFile);
    });
  });


  describe('item events and timers', () => {
    const NAME_RIGHT = '1773083297694'; // web layer 2, out manual
    const field = (itemID, name) => row(gc, itemID).querySelector(`[name="RundownItem[${name}]"]`);
    const calls = () => plain(gc.window.__events || []);
    before(() => {
      // An extension's functions, as onPlay/onNext/onStop name them.
      gc.window.eval(`
        window.__events = [];
        window.onPlayProbe = (args) => window.__events.push(['play', args]);
        window.onNextProbe = (args) => window.__events.push(['next', args]);
        window.onStopProbe = (args) => window.__events.push(['stop', args]);`);
    });
    const playAndStop = async (itemID) => {
      gc.window.playItem(row(gc, itemID));
      await gc.waitFor(() => fileItem(itemID).onair === 'true', 'on air');
      gc.window.playItem(row(gc, itemID));
      await gc.waitFor(() => fileItem(itemID).onair === 'false', 'off air');
    };

    it('onPlay and onStop call the extension function with its argument, a field value and the item ID', async () => {
      row(gc, NAME_RIGHT).querySelector('[data-update="f0"]').value = 'condition';
      field(NAME_RIGHT, 'function_onPlay').value = 'onPlayProbe | hello | 10 | f0';
      field(NAME_RIGHT, 'function_onStop').value = 'onStopProbe|bye|10';
      try {
        await playAndStop(NAME_RIGHT);
        await gc.waitFor(() => calls().length === 2, 'both events');
        assert.deepEqual(calls(), [
          ['play', ['hello', 'condition', NAME_RIGHT]],
          ['stop', ['bye', null, NAME_RIGHT]],
        ]);
      } finally {
        field(NAME_RIGHT, 'function_onPlay').value = '';
        field(NAME_RIGHT, 'function_onStop').value = '';
        gc.window.__events.length = 0;
      }
    });

    it('onNext calls the extension function when the item continues', async () => {
      field(TWO_STEPS, 'function_onNext').value = 'onNextProbe|step|10';
      try {
        gc.window.playItem(row(gc, TWO_STEPS));
        await gc.waitFor(() => fileItem(TWO_STEPS).onair === 'true', 'on air');
        gc.window.nextItem(row(gc, TWO_STEPS));
        await gc.waitFor(() => calls().length === 1, 'the event');
        assert.deepEqual(calls(), [['next', ['step', null, TWO_STEPS]]]);
        gc.window.playItem(row(gc, TWO_STEPS), 'stop');
        await gc.waitFor(() => fileItem(TWO_STEPS).onair === 'false', 'off air');
      } finally {
        field(TWO_STEPS, 'function_onNext').value = '';
        gc.window.__events.length = 0;
      }
    });

    it('a missing extension function is reported for every event', async () => {
      for (const name of ['function_onPlay', 'function_onStop']) field(NAME_RIGHT, name).value = 'noSuchExtensionFunction||10';
      try {
        await playAndStop(NAME_RIGHT);
        await gc.waitFor(() => /Function "noSuchExtensionFunction" not found/.test(slider(gc)), 'the message');
        await sleep(100);
        assert.deepEqual(gc.pageErrors(), []);
      } finally {
        for (const name of ['function_onPlay', 'function_onStop']) field(NAME_RIGHT, name).value = '';
      }
    });

    it('an item with a timed out mode stops by itself', async () => {
      field(NAME_RIGHT, 'out').value = '300';
      try {
        gc.window.playItem(row(gc, NAME_RIGHT));
        await gc.waitFor(() => fileItem(NAME_RIGHT).onair === 'true', 'on air');
        assert.ok(row(gc, NAME_RIGHT).querySelector('[data-spx-name="icon"]').classList.contains('playAuto'));
        await gc.waitFor(() => fileItem(NAME_RIGHT).onair === 'false', 'stopped by its timer');
        assert.ok(!row(gc, NAME_RIGHT).querySelector('[data-spx-name="icon"]').classList.contains('playAuto'));
      } finally {
        field(NAME_RIGHT, 'out').value = 'manual';
      }
    });

    it('stopping a timed item by hand cancels its timer', async () => {
      field(NAME_RIGHT, 'out').value = '400';
      try {
        gc.window.playItem(row(gc, NAME_RIGHT));
        await gc.waitFor(() => row(gc, NAME_RIGHT).getAttribute('data-spx-timerid'), 'the timer');
        await gc.waitFor(() => fileItem(NAME_RIGHT).onair === 'true', 'on air');
        const sent = spx.listener.record('SPXMessage2Client');
        gc.window.playItem(row(gc, NAME_RIGHT)); // stop
        assert.equal(row(gc, NAME_RIGHT).getAttribute('data-spx-timerid'), '');
        await gc.waitFor(() => fileItem(NAME_RIGHT).onair === 'false', 'off air');
        await sleep(600); // past the timer
        const stops = sent.messages().filter((m) => m.spxcmd === 'stopTemplate' && m.webplayout === '2');
        assert.equal(stops.length, 1, 'only the stop by hand');
      } finally {
        field(NAME_RIGHT, 'out').value = 'manual';
      }
    });

    it('playing another item on the same layer cancels the auto-out of the one it replaces', async () => {
      const OTHER_ON_2 = TWO_STEPS; // also web layer 2
      field(NAME_RIGHT, 'out').value = '5000';
      try {
        gc.window.playItem(row(gc, NAME_RIGHT));
        await gc.waitFor(() => row(gc, NAME_RIGHT).getAttribute('data-spx-timerid'), 'the timer');
        gc.window.playItem(row(gc, OTHER_ON_2));
        assert.equal(row(gc, NAME_RIGHT).getAttribute('data-spx-onair'), 'false');
        assert.equal(row(gc, NAME_RIGHT).getAttribute('data-spx-timerid'), '', 'its timer cancelled');
        assert.ok(!row(gc, NAME_RIGHT).querySelector('[data-spx-name="icon"]').classList.contains('playAuto'));
        await gc.waitFor(() => fileItem(OTHER_ON_2).onair === 'true', 'the other on air');
        gc.window.playItem(row(gc, OTHER_ON_2), 'stop');
        await gc.waitFor(() => fileItem(OTHER_ON_2).onair === 'false', 'off air');
      } finally {
        field(NAME_RIGHT, 'out').value = 'manual';
      }
    });

    it('Enter in a text field closes the editor', () => {
      focus(gc, NAME_RIGHT);
      gc.window.ToggleExpand(row(gc, NAME_RIGHT));
      assert.equal(gc.window.eval('APPSTATE'), 'EDITING');
      const input = row(gc, NAME_RIGHT).querySelector('[onkeypress*="applyTextEditChanges"]');
      input.dispatchEvent(new gc.window.KeyboardEvent('keypress', { keyCode: 13, which: 13, bubbles: true }));
      assert.equal(row(gc, NAME_RIGHT).querySelector('#Expanded').style.display, 'none');
      assert.equal(gc.window.eval('APPSTATE'), 'DEFAULT');
    });

    it('a refused layer or out mode change says so', async () => {
      const datafile = gc.document.getElementById('datafile');
      const realFile = datafile.value;
      datafile.value = spx.rundownFile(PROJECT, 'NoSuchRundown');
      gc.window.prompt = () => '3'; // its layer is 2
      try {
        const button = (name) => row(gc, NAME_RIGHT).querySelector(`[data-name="${name}"]`);
        await gc.window.revealItemLayer(button('web'));
        await gc.waitFor(() => /Unable to change value/.test(slider(gc)), 'the layer message');
        gc.document.getElementById('messageSlider').textContent = '';
        gc.window.prompt = () => '5000';
        await gc.window.revealItemTiming(button('out'));
        await gc.waitFor(() => /Unable to change value/.test(slider(gc)), 'the out message');
      } finally {
        datafile.value = realFile;
      }
    });

    it('the rundown options open and close from the header', async () => {
      const options = gc.document.getElementById('rdOptionsCollapsible');
      gc.window.toggleRundownSettings();
      assert.equal(options.style.display, 'block');
      gc.window.toggleRundownSettings();
      await gc.waitFor(() => options.style.display === 'none', 'closed');
    });

    it('Sortable saves the new order when a drag ends', async () => {
      const list = gc.document.getElementById('itemList');
      const rows = [...list.querySelectorAll('.itemrow')];
      list.insertBefore(rows[1], rows[0]);
      gc.window.eval('sortable').options.onEnd({});
      const expected = pageRows();
      await gc.waitFor(() => JSON.stringify(ids()) === JSON.stringify(expected), 'the new order saved');
    });
  });

});
