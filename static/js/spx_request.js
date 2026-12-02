// Requests from SPX pages to the SPX server, with one way of reporting
// failures. Loaded before spx_gc.js on every page that uses them.
//
// Uses XMLHttpRequest, so it needs nothing else on the page (the renderer
// page has no axios).


// Sends a request and resolves with the server's answer: an object when
// the answer is JSON, otherwise its text. `data`, when given, is sent as
// JSON (and makes the default method POST).
//
// Rejects with an Error: .status is the HTTP status (0 when the server
// could not be reached), .message the server's answer (or its .error /
// .message field), .body the whole answer.
function spxRequest(url, options) {
    options = options || {};
    const hasData = options.data !== undefined;
    const method = options.method || (hasData ? 'POST' : 'GET');
    return new Promise(function (resolve, reject) {
        const xhr = new XMLHttpRequest();
        xhr.open(method, url);
        if (hasData) xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onload = function () {
            let body = xhr.responseText;
            if (/json/i.test(xhr.getResponseHeader('Content-Type') || '')) {
                try { body = JSON.parse(body); } catch (e) { /* keep the text */ }
            }
            if (xhr.status >= 200 && xhr.status < 300) return resolve(body);
            const text = typeof body === 'string' ? body : body && (body.error || body.message);
            const error = new Error(text || 'HTTP ' + xhr.status);
            error.status = xhr.status;
            error.body = body;
            reject(error);
        };
        xhr.onerror = function () {
            const error = new Error('SPX server connection error');
            error.status = 0;
            reject(error);
        };
        xhr.send(hasData ? JSON.stringify(options.data) : null);
    });
} // spxRequest


// Shows a failed request in the status bar and, with `slider`, in the
// message slider too (each where the page has one); always in the console.
function reportRequestError(error, slider) {
    const msg = error.message || 'SPX request error, see console';
    console.log('SPX request failed (' + error.status + '): ' + msg);
    if (typeof statusbar === 'function') statusbar(msg, 'error');
    // The slider is for answers from the server; a lost connection is
    // already shown in the status bar.
    if (slider && error.status !== 0 && typeof showMessageSlider === 'function') {
        showMessageSlider(msg, 'error');
    }
} // reportRequestError


// POSTs `data` and shows the server's answer in the status bar, or the
// failure in the status bar and message slider. Resolves with the answer
// (null on failure).
//
// The prepopulated flag tells /gc/playout to play the values as sent
// instead of reading them from the rundown file; show and global extras
// use it.
function ajaxpost(urlPath, data, prepopulated = 'false') {
    data.prepopulated = prepopulated == 'true' ? 'true' : 'false';
    const done = function () { if (typeof working === 'function') working(''); };
    return spxRequest(urlPath, { data: data })
        .then(function (answer) {
            done();
            if (typeof statusbar === 'function') statusbar(answer);
            else if (answer) console.log('Post response', answer); // a page without a status bar
            return answer;
        })
        .catch(function (error) {
            done();
            reportRequestError(error, true);
            return null;
        });
} // ajaxpost
