# Signaling Protocol Reference

This document describes the complete **signaling protocol** between the WebRTC client
(`public/js/main.js`) and the Node signaling server (`index.js`), implemented over
**Socket.IO 1.x**.

WebRTC peers cannot connect without first exchanging session descriptions (SDP) and ICE
candidates. The server provides this out-of-band channel; it **relays** messages between
the (at most two) peers in a room and **never** touches the media itself.

- **Transport:** Socket.IO over the same HTTP server that serves the app.
- **Client connects with:** `io.connect()` (in `main.js`).
- **Server entry point:** `io.sockets.on('connection', …)` (in `index.js`).
- **Room model:** A "room" is a Socket.IO room keyed by the name the user types at the
  `prompt('Enter room name:')`. A room holds **0, 1, or 2** sockets.

---

## Relay model

Two kinds of traffic flow through the socket:

1. **Control events** (`create or join`, `created`, `join`, `joined`, `ready`, `full`) —
   used once, to pair the two peers and signal readiness.
2. **`message` events** — the actual WebRTC negotiation payloads (offer, answer, ICE
   candidates) and the application-level `"bye"`. The server relays each `message` to the
   *other* socket in the room:

   ```js
   socket.in(room).emit('message', message, room);
   ```

   `socket.in(room)` targets everyone in the room **except the sender**, so in a
   two-person room the message reaches exactly the remote peer.

---

## Event catalogue

### Direction summary

| Event | Direction | Purpose |
| --- | --- | --- |
| `create or join` | client → server | Request to create or join a room |
| `created` | server → client | Room was created; recipient is the **initiator** |
| `join` | server → room | A second peer is joining; recipient is the initiator |
| `joined` | server → client | Recipient successfully **joined** as the second peer |
| `ready` | server → room | Room is now paired *(emitted, but no client handler — see notes)* |
| `full` | server → client | Room already has two peers; join refused |
| `message` | both ways | WebRTC negotiation payloads and `"bye"` (relayed) |
| `log` | server → client | Diagnostic logging mirrored to the browser console |
| `ipaddr` | both ways | Server returns its non-loopback IPv4 *(unused by current client)* |
| `bye` | client → server | Defined server-side; only logs *(see notes)* |

---

### `create or join`  — client → server

- **Emitted by:** `main.js`, immediately after connecting, if the prompted room name is
  non-empty: `socket.emit('create or join', room)`.
- **Payload:** `room` *(string)* — the room name.
- **Server handling (`index.js`):** counts the sockets already in `room` via
  `io.sockets.adapter.rooms[room]` and branches:

  | `numClients` | Server does | Emits |
  | --- | --- | --- |
  | `0` | `socket.join(room)` | `created` → sender |
  | `1` | emits `join` to room, `socket.join(room)`, then emits `ready` to room | `join` (room), `joined` (sender), `ready` (room) |
  | `≥ 2` | nothing (no join) | `full` → sender |

---

### `created`  — server → client

- **Trigger:** the room was empty; the requester is the first/initiating peer.
- **Payload:** `room` *(string)*, `socket.id` *(string)*.
  *(The client handler reads only `room`.)*
- **Client handling:** sets `isInitiator = true`. The initiator is the peer that will later
  create the SDP **offer** (`doCall()`).

---

### `join`  — server → room

- **Trigger:** a second peer issues `create or join` for a room that already has one peer.
  Emitted to the room **before** the second peer joins, so in practice it is delivered to
  the existing **initiator**.
- **Payload:** `room` *(string)*.
- **Client handling:** sets `isChannelReady = true` on the initiator side.

---

### `joined`  — server → client

- **Trigger:** the requesting peer is the second to enter the room.
- **Payload:** `room` *(string)*, `socket.id` *(string)*.
  *(The client handler reads only `room`.)*
- **Client handling:** sets `isChannelReady = true` on the joiner side.

---

### `ready`  — server → room

- **Trigger:** emitted to the room right after the second peer joins.
- **Payload:** none.
- **Client handling:** **none.** `main.js` does not register a `ready` listener. Readiness
  is instead driven by `join`/`joined`. This event is effectively vestigial in the current
  client (see [Notes & quirks](#notes--quirks)).

---

### `full`  — server → client

- **Trigger:** a third peer attempts to join a room that already holds two sockets.
- **Payload:** `room` *(string)*.
- **Client handling:** logs `Room <room> is full` to the console. The peer is **not**
  connected and no media is exchanged.

---

### `message`  — both directions (relayed)

This is the workhorse event. The client sends negotiation data with `sendMessage()`:

```js
function sendMessage(message, room) {
  socket.emit('message', message, room);
}
```

The server relays it to the other peer:

```js
socket.on('message', function(message, room) {
  socket.in(room).emit('message', message, room);
});
```

- **Payload:** `message` *(string **or** object)*, `room` *(string)*.

The receiving client (`socket.on('message', …)`) dispatches on the payload:

| Payload | Sent when | Receiver action |
| --- | --- | --- |
| `"got user media"` *(string)* | a peer has obtained its local camera/mic (`gotStream`) | call `maybeStart()` |
| `{ type: "offer", sdp, … }` | initiator created an SDP offer (`doCall`) | if not initiator and not started, `maybeStart()`; then `setRemoteDescription(offer)` and `doAnswer()` |
| `{ type: "answer", sdp, … }` | joiner created an SDP answer (`doAnswer`) | if started, `setRemoteDescription(answer)` |
| `{ type: "candidate", label, id, candidate }` | an ICE candidate was gathered (`handleIceCandidate`) | if started, `addIceCandidate(new RTCIceCandidate({ sdpMLineIndex: label, candidate }))` |
| `"bye"` *(string)* | a peer hangs up or unloads the page | if started, `handleRemoteHangup()` |

**Candidate payload shape** (built in `handleIceCandidate`):

```js
{
  type: 'candidate',
  label: event.candidate.sdpMLineIndex,  // → mapped back to sdpMLineIndex on receipt
  id:    event.candidate.sdpMid,         // carried but not used on receipt
  candidate: event.candidate.candidate
}
```

---

### `log`  — server → client

- **Trigger:** the server calls its internal `log()` helper at various points (room
  creation, join, etc.).
- **Payload:** `array` — `['Message from server:', …args]`.
- **Client handling:** `console.log.apply(console, array)` — mirrors server-side logs into
  the browser console for debugging.

---

### `ipaddr`  — both directions

- **Client → server:** an `ipaddr` emit asks the server for its address.
- **Server handling:** iterates `os.networkInterfaces()` and emits `ipaddr` back with the
  first non-loopback IPv4 address found.
- **Client handling:** **none** in the current client. `main.js` neither emits nor listens
  for `ipaddr`, so this is a server capability that is currently unused.

---

### `bye`  — client → server

- **Server handling:** `socket.on('bye', …)` exists but only runs
  `console.log('received bye')` on the **server**. It does **not** relay anything to the room.
- **Note:** the current client never calls `socket.emit('bye')` directly. Hang-up is
  signaled through the `message` channel with the payload string `"bye"` (see the
  `message` table above), not through this dedicated `bye` event.

---

## End-to-end walkthrough

Peer **A** opens room `foo` first (initiator); Peer **B** opens the same room (joiner).

1. **A** → `create or join "foo"`. Server: room empty → `created` → **A** sets
   `isInitiator = true`. A requests media; on success its `gotStream` fires
   `message:"got user media"` (no one else is in the room yet, so it is not delivered).
2. **B** → `create or join "foo"`. Server: one client present →
   - `join` → room (reaches **A**, which sets `isChannelReady = true`),
   - **B** joins, `joined` → **B** (sets `isChannelReady = true`),
   - `ready` → room (no client handler).
3. **B** requests media; its `gotStream` fires `message:"got user media"`, relayed to **A**.
4. **A** receives `"got user media"` → `maybeStart()`: builds the `RTCPeerConnection`, adds
   its stream, and (being the initiator) calls `doCall()` → creates an **offer** →
   `message:{offer}` relayed to **B**.
5. **B** receives the offer → `maybeStart()` (it is not the initiator, so no offer) →
   `setRemoteDescription(offer)` → `doAnswer()` → `message:{answer}` relayed to **A**.
6. **A** receives the answer → `setRemoteDescription(answer)`.
7. Both peers exchange `message:{candidate}` events as ICE candidates are gathered, calling
   `addIceCandidate` on receipt. Once a viable path is found, **media flows directly P2P**.
8. When **A** hangs up or closes the tab, `window.onbeforeunload` → `message:"bye"` relayed
   to **B** → `handleRemoteHangup()` tears down **B**'s peer connection.

---

## Notes & quirks

- **Readiness gating.** Negotiation does not start on `join`/`joined`; it starts when the
  `"got user media"` message arrives, because `maybeStart()` requires
  `!isStarted && localStream && isChannelReady` to all hold.
- **`ready` has no client listener** — it is emitted but ignored.
- **`bye` server event only logs** — real hang-up uses `message:"bye"`.
- **`ipaddr` is unused** by the current client.
- **Socket.IO 1.x specifics.** Room membership is read via
  `io.sockets.adapter.rooms[room]` and `clientsInRoom.sockets`. These shapes changed in
  Socket.IO 2.x/3.x/4.x; porting requires updating `index.js` accordingly.
