// The Socket.IO server, which server.js makes and attaches at start-up.
// Modules send to the pages through emit(); server() is the server itself
// (its connected sockets, its engine).

let io = null;

function attach(server) {
  io = server;
  return io;
}

function server() {
  if (!io) throw new Error('The Socket.IO server is not attached yet (server.js attaches it at start-up).');
  return io;
}

// io.emit(): to every connected page.
function emit(...args) {
  return server().emit(...args);
}

module.exports = { attach, server, emit };
