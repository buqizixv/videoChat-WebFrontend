'use strict';

/**
 * @file Signaling server for the WebRTC video chat app.
 *
 * An Express + Socket.IO (1.x) server that (1) serves the single-page client and its
 * static assets and (2) acts as the WebRTC **signaling** relay. It pairs at most two
 * peers per room and forwards their SDP offers/answers and ICE candidates; it never
 * touches the media stream itself, which flows directly peer-to-peer.
 *
 * Listens on `process.env.PORT` (default `8000`).
 *
 * @see docs/signaling-protocol.md for the full event reference.
 */

//Loading dependencies & initializing express
var os = require('os');
var express = require('express');
var app = express();
var http = require('http');
//For signalling in WebRTC
var socketIO = require('socket.io');


app.use(express.static('public'))

/**
 * GET / — serves the single-page video chat UI.
 *
 * Renders the EJS template at `views/index.ejs`. Express infers the EJS engine from the
 * `.ejs` file extension (the `ejs` package is a dependency), so no explicit `view engine`
 * setting is required. Static assets (CSS/JS) are served separately from `public/` via
 * `express.static` above.
 *
 * @param {express.Request}  req - The incoming HTTP request.
 * @param {express.Response} res - The response object used to render the page.
 * @returns {void}
 */
app.get("/", function(req, res){
	res.render("index.ejs");
});

var server = http.createServer(app);

server.listen(process.env.PORT || 8000);

var io = socketIO(server);

/**
 * Socket.IO connection handler — the signaling hub for every client.
 *
 * Fires once per connected client. The server acts purely as a signaling relay: it pairs
 * up to two peers per room and forwards `message` payloads (SDP offers/answers, ICE
 * candidates, and the "bye" string) between them. It never sees or carries media — that
 * travels peer-to-peer over WebRTC.
 *
 * Registers the per-socket listeners: `message`, `create or join`, `ipaddr`, and `bye`.
 *
 * @param {SocketIO.Socket} socket - The newly connected client's socket.
 * @listens connection
 */
io.sockets.on('connection', function(socket) {

	/**
	 * Send a server-side log line to this client's browser console.
	 *
	 * Emits a `log` event whose payload is an array: the literal prefix
	 * `'Message from server:'` followed by every argument passed to `log()`.
	 * `arguments` is array-like, so `Array.prototype.push.apply` is used to append
	 * all of them. The client's `log` handler replays the array via `console.log`.
	 *
	 * @param {...*} args - Arbitrary values to surface in the client console.
	 * @returns {void}
	 * @fires log
	 */
	function log() {
	  var array = ['Message from server:'];
	  array.push.apply(array, arguments);
	  socket.emit('log', array);
	}
  
    
    //Defining Socket Connections
    /**
     * `message` — relay a signaling payload to the other peer in the room.
     *
     * The server does not interpret the payload; it forwards it to everyone else in the
     * room via `socket.in(room)` (which excludes the sender), so in a two-person room it
     * reaches exactly the remote peer. Payloads include the `"got user media"` string,
     * SDP offer/answer objects, ICE `candidate` objects, and the `"bye"` string.
     *
     * @param {(string|Object)} message - The signaling payload to relay verbatim.
     * @param {string} room - The room name to relay within.
     * @returns {void}
     * @listens message
     * @fires message
     */
    socket.on('message', function(message, room) {
	  log('Client said: ', message);
	  // for a real app, would be room-only (not broadcast)
	  socket.in(room).emit('message', message, room);
	});
  
	/**
	 * `create or join` — pair up to two peers in a named room.
	 *
	 * Counts the sockets already in `room` (via the Socket.IO 1.x adapter) and branches:
	 * - 0 clients: the sender creates the room → emits `created` to the sender (initiator).
	 * - 1 client: the sender becomes the second peer → emits `join` to the room, joins the
	 *   sender, emits `joined` to the sender, then emits `ready` to the room.
	 * - 2+ clients: the room is full → emits `full` to the sender (no join).
	 *
	 * @param {string} room - The room name requested by the client.
	 * @returns {void}
	 * @listens create or join
	 * @fires created
	 * @fires join
	 * @fires joined
	 * @fires ready
	 * @fires full
	 */
	socket.on('create or join', function(room) {
	  log('Received request to create or join room ' + room);
  
	  var clientsInRoom = io.sockets.adapter.rooms[room];
	  var numClients = clientsInRoom ? Object.keys(clientsInRoom.sockets).length : 0;
	  log('Room ' + room + ' now has ' + numClients + ' client(s)');
  
	  if (numClients === 0) {
		socket.join(room);
		log('Client ID ' + socket.id + ' created room ' + room);
		socket.emit('created', room, socket.id);
  
	  } else if (numClients === 1) {
		log('Client ID ' + socket.id + ' joined room ' + room);
		io.sockets.in(room).emit('join', room);
		socket.join(room);
		socket.emit('joined', room, socket.id);
		io.sockets.in(room).emit('ready');
	  } else { // max two clients
		socket.emit('full', room);
	  }
	});
  
	/**
	 * `ipaddr` — report the server's first non-loopback IPv4 address.
	 *
	 * Walks `os.networkInterfaces()` and emits an `ipaddr` event back to the requesting
	 * socket for each IPv4 interface that is not `127.0.0.1`. Intended to help a client
	 * discover the host's LAN address.
	 *
	 * Note: the current client (`public/js/main.js`) neither emits nor listens for
	 * `ipaddr`, so this handler is presently unused.
	 *
	 * @returns {void}
	 * @listens ipaddr
	 * @fires ipaddr
	 */
	socket.on('ipaddr', function() {
	  var ifaces = os.networkInterfaces();
	  for (var dev in ifaces) {
		ifaces[dev].forEach(function(details) {
		  if (details.family === 'IPv4' && details.address !== '127.0.0.1') {
			socket.emit('ipaddr', details.address);
		  }
		});
	  }
	});
  
	/**
	 * `bye` — server-side hang-up acknowledgement (logging only).
	 *
	 * Logs `'received bye'` to the **server** console and does nothing else; it does not
	 * notify the room. In practice the client signals hang-up through the `message`
	 * channel with the payload string `"bye"` (handled by the remote peer's
	 * `handleRemoteHangup`), so this dedicated event is currently vestigial.
	 *
	 * @returns {void}
	 * @listens bye
	 */
	socket.on('bye', function(){
	  console.log('received bye');
	});
  
  });