// Routers and the error handler shared by all route files.
//
// Express 4 does not catch errors from async route handlers: when one
// throws (or a promise it awaits rejects), the request gets no answer and
// hangs until the client gives up, and Node reports an unhandled
// rejection. Routers made by createRouter() pass such errors to next(),
// so errorHandler (the last middleware in server.js) answers them.
//
// So a handler only needs its own try/catch when it answers an error in
// a special way (a particular status, message or page). For "log it and
// answer 500" it can simply let the error through.

const express = require('express');
const logger = require('./logger.js');

const ROUTE_METHODS = ['all', 'get', 'post', 'put', 'patch', 'delete', 'use'];

// Calls handler and sends a thrown error or a rejected promise to next().
// Error-handling middleware (4 arguments) and non-functions (paths) are
// returned as they are.
function forwardErrors(handler) {
  if (Array.isArray(handler)) return handler.map(forwardErrors);
  if (typeof handler !== 'function' || handler.length === 4) return handler;
  return function (req, res, next) {
    try {
      const result = handler.call(this, req, res, next);
      if (result && typeof result.then === 'function') result.then(undefined, next);
      return result;
    } catch (error) {
      return next(error);
    }
  };
}

function createRouter(options) {
  const router = express.Router(options);
  for (const method of ROUTE_METHODS) {
    const register = router[method].bind(router);
    router[method] = (...args) => register(...args.map(forwardErrors));
  }
  return router;
}

// Answers errors that reached Express: from handlers (see above) and from
// middleware such as the body parser (invalid JSON: status 400).
// eslint-disable-next-line no-unused-vars
// An error that errorHandler answers with `status` and, for a 4xx status,
// with `message` as it is (e.g. throw httpError(404, 'Rundown file not
// found: ' + file)).
function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function errorHandler(err, req, res, next) {
  const status = Number(err && (err.status || err.statusCode)) || 500;
  const clientError = status >= 400 && status < 500;
  const message = String((err && err.message) || err);
  if (clientError) {
    logger.warn(req.method + ' ' + req.originalUrl.split('?')[0] + ': ' + status + ' ' + message);
  } else {
    logger.error(req.method + ' ' + req.originalUrl.split('?')[0] + ' failed: ' + ((err && err.stack) || message));
  }
  if (res.headersSent) return next(err); // Express then closes the connection
  // Client errors carry a message meant for the client (err.expose); for
  // others, the details are in the log.
  const answer = clientError && err && err.expose !== false ? message : 'Server error in ' + req.method + ' ' + req.path + ': ' + message;
  res.status(clientError ? status : 500);
  // The public API answers JSON; the UI shows the text in its status bar.
  if (/^\/api\/v1(\/|$)/i.test(req.originalUrl)) return res.json({ error: answer });
  return res.type('text').send(answer);
}

module.exports = { createRouter, errorHandler, forwardErrors, httpError };
