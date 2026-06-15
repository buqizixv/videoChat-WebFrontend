'use strict';

/**
 * @file WebRTC client for the video chat app.
 *
 * Runs in the browser. Responsibilities:
 * 1. Capture the local camera/microphone (`getUserMedia`).
 * 2. Join a room and run the WebRTC offer/answer/ICE handshake over the Socket.IO
 *    signaling channel (see {@link sendMessage} and the `socket.on('message', …)` router).
 * 3. Render the local and remote `<video>` elements.
 *
 * The peer that joins a room first becomes the *initiator* (creates the SDP offer); the
 * second peer answers. The server only relays signaling — media flows directly P2P.
 *
 * @see docs/signaling-protocol.md for the full event reference.
 */

/**
 * Module-level signaling/connection state for this peer.
 *
 * - `isChannelReady` {boolean} — both peers are present in the room (set on `join`/`joined`).
 * - `isInitiator`    {boolean} — this peer creates the offer (set on `created`).
 * - `isStarted`      {boolean} — the RTCPeerConnection has been created (guards {@link maybeStart}).
 * - `localStream`    {MediaStream} — the local camera/microphone stream.
 * - `pc`             {RTCPeerConnection} — the active peer connection (null when torn down).
 * - `remoteStream`   {MediaStream} — the remote peer's stream once received.
 * - `turnReady`      {boolean} — legacy flag (declared but unused in this client).
 */
//Defining some global utility variables
var isChannelReady = false;
var isInitiator = false;
var isStarted = false;
var localStream;
var pc;
var remoteStream;
var turnReady;

/**
 * RTCPeerConnection configuration (ICE servers).
 *
 * Aliased from the global `turnConfig` defined in `public/js/config.js`, which must be
 * loaded before this file. Passed to `new RTCPeerConnection(pcConfig)` in
 * {@link createPeerConnection}. See README "TURN / STUN configuration".
 * @type {RTCConfiguration}
 */
//Initialize turn/stun server here
var pcConfig = turnConfig;

var localStreamConstraints = {
    audio: true,
    video: true
  };


//Not prompting for room name
//var room = 'foo';

// Prompting for room name:
var room = prompt('Enter room name:');

//Initializing socket.io
var socket = io.connect();

if (room !== '') {
  socket.emit('create or join', room);
  console.log('Attempted to create or  join room', room);
}

//Defining socket connections for signalling
/**
 * `created` — this peer created (and is alone in) the room.
 *
 * Marks this peer as the initiator; it will later create the SDP offer once both peers
 * have media and the channel is ready (see {@link maybeStart}/{@link doCall}).
 *
 * @param {string} room - The room name.
 * @returns {void}
 * @listens created
 */
socket.on('created', function(room) {
  console.log('Created room ' + room);
  isInitiator = true;
});

/**
 * `full` — the room already holds two peers; this peer was refused.
 *
 * Logs the condition. No peer connection is established.
 *
 * @param {string} room - The room name that was full.
 * @returns {void}
 * @listens full
 */
socket.on('full', function(room) {
  console.log('Room ' + room + ' is full');
});

/**
 * `join` — a second peer is joining the room.
 *
 * Delivered to the existing peer (the initiator). Marks the signaling channel ready so
 * that {@link maybeStart} can proceed once local media is available.
 *
 * @param {string} room - The room name.
 * @returns {void}
 * @listens join
 */
socket.on('join', function (room){
  console.log('Another peer made a request to join room ' + room);
  console.log('This peer is the initiator of room ' + room + '!');
  isChannelReady = true;
});

/**
 * `joined` — this peer successfully joined as the second participant.
 *
 * Marks the signaling channel ready (this peer is the answerer, not the initiator).
 *
 * @param {string} room - The room name.
 * @returns {void}
 * @listens joined
 */
socket.on('joined', function(room) {
  console.log('joined: ' + room);
  isChannelReady = true;
});

/**
 * `log` — replay a server-side diagnostic message in the browser console.
 *
 * @param {Array.<*>} array - Values forwarded by the server's `log()` helper.
 * @returns {void}
 * @listens log
 */
socket.on('log', function(array) {
  console.log.apply(console, array);
});


//Driver code
/**
 * `message` — handle a signaling payload relayed from the remote peer.
 *
 * This is the client-side signaling router. It dispatches on the payload:
 * - `"got user media"` → {@link maybeStart} (the remote peer now has media).
 * - `{type:'offer'}`   → if not the initiator and not started, {@link maybeStart};
 *                         then `setRemoteDescription(offer)` and {@link doAnswer}.
 * - `{type:'answer'}`  → if started, `setRemoteDescription(answer)`.
 * - `{type:'candidate'}` → if started, add the ICE candidate (reconstructing it from
 *                          `label`/`candidate`).
 * - `"bye"`            → if started, {@link handleRemoteHangup}.
 *
 * @param {(string|RTCSessionDescriptionInit|Object)} message - The relayed payload.
 * @param {string} room - The room the message belongs to.
 * @returns {void}
 * @listens message
 */
socket.on('message', function(message, room) {
    console.log('Client received message:', message,  room);
    if (message === 'got user media') {
      maybeStart();
    } else if (message.type === 'offer') {
      if (!isInitiator && !isStarted) {
        maybeStart();
      }
      pc.setRemoteDescription(new RTCSessionDescription(message));
      doAnswer();
    } else if (message.type === 'answer' && isStarted) {
      pc.setRemoteDescription(new RTCSessionDescription(message));
    } else if (message.type === 'candidate' && isStarted) {
      var candidate = new RTCIceCandidate({
        sdpMLineIndex: message.label,
        candidate: message.candidate
      });
      pc.addIceCandidate(candidate);
    } else if (message === 'bye' && isStarted) {
      handleRemoteHangup();
    }
});
  


//Function to send message in a room
/**
 * Send a signaling payload to the room via the server relay.
 *
 * Emits a Socket.IO `message` event; the server forwards it to the other peer in `room`.
 * Used for `"got user media"`, SDP offers/answers, ICE candidates, and `"bye"`.
 *
 * @param {(string|RTCSessionDescriptionInit|Object)} message - The payload to relay.
 * @param {string} room - The destination room name.
 * @returns {void}
 * @fires message
 */
function sendMessage(message, room) {
  console.log('Client sending message: ', message, room);
  socket.emit('message', message, room);
}



//Displaying Local Stream and Remote Stream on webpage
var localVideo = document.querySelector('#localVideo');
var remoteVideo = document.querySelector('#remoteVideo');
console.log("Going to find Local media");
navigator.mediaDevices.getUserMedia(localStreamConstraints)
.then(gotStream)
.catch(function(e) {
  alert('getUserMedia() error: ' + e.name);
});

//If found local stream
/**
 * `getUserMedia` success callback — local camera/mic is available.
 *
 * Stores the stream, shows it in the local `<video>`, and announces readiness to the peer
 * with a `"got user media"` message. If this peer is the initiator, attempts to start
 * negotiation via {@link maybeStart}.
 *
 * @param {MediaStream} stream - The captured local media stream.
 * @returns {void}
 * @fires message
 */
function gotStream(stream) {
  console.log('Adding local stream.');
  localStream = stream;
  localVideo.srcObject = stream;
  sendMessage('got user media', room);
  if (isInitiator) {
    maybeStart();
  }
}


console.log('Getting user media with constraints', localStreamConstraints);

//If initiator, create the peer connection
/**
 * Create the peer connection and (if initiator) begin negotiation — once, when ready.
 *
 * Proceeds only when all preconditions hold: not already started, local media exists, and
 * the signaling channel is ready (`!isStarted && localStream && isChannelReady`). It then
 * builds the {@link createPeerConnection|RTCPeerConnection}, adds the local stream, marks
 * the session started, and — for the initiator only — kicks off the offer via {@link doCall}.
 *
 * Idempotent: the `isStarted` guard ensures the connection is created at most once. It is
 * invoked both after obtaining local media and on receiving the peer's `"got user media"`
 * / offer messages, hence the guard.
 *
 * @returns {void}
 */
function maybeStart() {
  console.log('>>>>>>> maybeStart() ', isStarted, localStream, isChannelReady);
  if (!isStarted && typeof localStream !== 'undefined' && isChannelReady) {
    console.log('>>>>>> creating peer connection');
    createPeerConnection();
    pc.addStream(localStream);
    isStarted = true;
    console.log('isInitiator', isInitiator);
    if (isInitiator) {
      doCall();
    }
  }
}

//Sending bye if user closes the window
window.onbeforeunload = function() {
  sendMessage('bye', room);
};


//Creating peer connection
/**
 * Instantiate the RTCPeerConnection and wire its event handlers.
 *
 * Creates `pc` from {@link pcConfig} (the TURN/STUN config) and attaches:
 * - `onicecandidate`  → {@link handleIceCandidate} (relays gathered ICE candidates),
 * - `onaddstream`     → {@link handleRemoteStreamAdded} (renders the remote stream),
 * - `onremovestream`  → {@link handleRemoteStreamRemoved}.
 *
 * On failure it alerts the user and leaves `pc` unset. Uses the legacy `addStream`/
 * `onaddstream` API (shimmed by adapter.js).
 *
 * @returns {void}
 */
function createPeerConnection() {
  try {
    pc = new RTCPeerConnection(pcConfig);
    pc.onicecandidate = handleIceCandidate;
    pc.onaddstream = handleRemoteStreamAdded;
    pc.onremovestream = handleRemoteStreamRemoved;
    console.log('Created RTCPeerConnnection');
  } catch (e) {
    console.log('Failed to create PeerConnection, exception: ' + e.message);
    alert('Cannot create RTCPeerConnection object.');
    return;
  }
}

//Function to handle Ice candidates
/**
 * `RTCPeerConnection.onicecandidate` handler — trickle ICE candidates to the peer.
 *
 * When a candidate is gathered, relays it as a `message` of shape
 * `{ type:'candidate', label: sdpMLineIndex, id: sdpMid, candidate }`. A null
 * `event.candidate` marks the end of gathering and is only logged.
 *
 * @param {RTCPeerConnectionIceEvent} event - The ICE candidate event.
 * @returns {void}
 * @fires message
 */
function handleIceCandidate(event) {
  console.log('icecandidate event: ', event);
  if (event.candidate) {
    sendMessage({
      type: 'candidate',
      label: event.candidate.sdpMLineIndex,
      id: event.candidate.sdpMid,
      candidate: event.candidate.candidate
    }, room);
  } else {
    console.log('End of candidates.');
  }
}

/**
 * `createOffer` error callback — logs the failure.
 *
 * @param {*} event - The error reported by `createOffer`.
 * @returns {void}
 */
function handleCreateOfferError(event) {
  console.log('createOffer() error: ', event);
}

/**
 * Initiator: create an SDP offer and send it to the peer.
 *
 * Calls `pc.createOffer(...)` with {@link setLocalAndSendMessage} as success callback
 * (sets the local description and relays the offer) and {@link handleCreateOfferError}
 * on failure. Invoked from {@link maybeStart} only when this peer is the initiator.
 *
 * @returns {void}
 * @fires message
 */
function doCall() {
  console.log('Sending offer to peer');
  pc.createOffer(setLocalAndSendMessage, handleCreateOfferError);
}

/**
 * Answerer: create an SDP answer in response to the remote offer and send it.
 *
 * Called after `setRemoteDescription(offer)`. Uses the promise form of `createAnswer`,
 * resolving to {@link setLocalAndSendMessage} (sets the local description and relays the
 * answer) or {@link onCreateSessionDescriptionError} on failure.
 *
 * @returns {void}
 * @fires message
 */
function doAnswer() {
  console.log('Sending answer to peer.');
  pc.createAnswer().then(
    setLocalAndSendMessage,
    onCreateSessionDescriptionError
  );
}

/**
 * Apply a locally-created session description and relay it to the peer.
 *
 * Shared success callback for both {@link doCall} (offer) and {@link doAnswer} (answer):
 * sets the local description on `pc` and forwards the description as a `message`.
 *
 * @param {RTCSessionDescriptionInit} sessionDescription - The offer or answer to apply and send.
 * @returns {void}
 * @fires message
 */
function setLocalAndSendMessage(sessionDescription) {
  pc.setLocalDescription(sessionDescription);
  console.log('setLocalAndSendMessage sending message', sessionDescription);
  sendMessage(sessionDescription, room);
}

/**
 * `createAnswer` error callback.
 *
 * Note: references `trace()`, which is not defined in this file; if `createAnswer` ever
 * rejects, this handler would itself throw a ReferenceError. Documented as-is.
 *
 * @param {Error} error - The error reported by `createAnswer`.
 * @returns {void}
 */
function onCreateSessionDescriptionError(error) {
  trace('Failed to create session description: ' + error.toString());
}


/**
 * `RTCPeerConnection.onaddstream` handler — render the remote media.
 *
 * Stores the remote stream and attaches it to the remote `<video>` element. (Legacy
 * stream-based API, shimmed by adapter.js; the modern equivalent is `ontrack`.)
 *
 * @param {MediaStreamEvent} event - The add-stream event carrying `event.stream`.
 * @returns {void}
 */
function handleRemoteStreamAdded(event) {
  console.log('Remote stream added.');
  remoteStream = event.stream;
  remoteVideo.srcObject = remoteStream;
}

/**
 * `RTCPeerConnection.onremovestream` handler — logs remote stream removal.
 *
 * @param {MediaStreamEvent} event - The remove-stream event.
 * @returns {void}
 */
function handleRemoteStreamRemoved(event) {
  console.log('Remote stream removed. Event: ', event);
}

/**
 * Local hang-up: tear down the connection and notify the peer.
 *
 * Calls {@link stop} to close the peer connection, then sends a `"bye"` message so the
 * remote peer can tear down via {@link handleRemoteHangup}.
 *
 * @returns {void}
 * @fires message
 */
function hangup() {
  console.log('Hanging up.');
  stop();
  sendMessage('bye',room);
}

/**
 * Remote hang-up: the peer sent `"bye"`.
 *
 * Tears down the local peer connection via {@link stop} and clears the initiator flag so
 * a fresh negotiation could occur if a new peer joins.
 *
 * @returns {void}
 */
function handleRemoteHangup() {
  console.log('Session terminated.');
  stop();
  isInitiator = false;
}

/**
 * Close and discard the peer connection.
 *
 * Resets `isStarted`, closes `pc`, and sets it to `null`. Shared teardown used by both
 * {@link hangup} and {@link handleRemoteHangup}.
 *
 * @returns {void}
 */
function stop() {
  isStarted = false;
  pc.close();
  pc = null;
}