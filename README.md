# Video Chat — WebRTC Front End

A minimal **peer-to-peer video chat** web application built with **WebRTC** for media
transport and **Socket.IO** for signaling. Two users join the same room (by name) and
are connected directly browser-to-browser; the Node/Express server only relays the
signaling messages needed to establish the connection — it never carries the audio/video
media itself.

> A live instance has historically been deployed at
> `https://desolate-depths-86299.herokuapp.com/` (Heroku). Availability is not guaranteed.

## Features

- One-to-one (two-participant) video + audio calls.
- Room-based pairing: the **first** visitor to a room becomes the *initiator*, the
  **second** becomes the *joiner*, and any further visitor is rejected as `full`.
- WebRTC `adapter.js` shim is loaded for cross-browser compatibility.
- TURN/STUN configuration is isolated in a single client file (`public/js/config.js`).

---

## Table of contents

- [Architecture](#architecture)
  - [Components](#components)
  - [Signaling flow (Socket.IO)](#signaling-flow-socketio)
  - [WebRTC negotiation sequence](#webrtc-negotiation-sequence)
- [Getting started](#getting-started)
- [TURN / STUN configuration](#turn--stun-configuration)
- [Project structure](#project-structure)
- [Further documentation](#further-documentation)
- [Known quirks & limitations](#known-quirks--limitations)

---

## Architecture

WebRTC lets two browsers exchange media directly, but they first need to discover each
other and agree on codecs, encryption keys, and network paths. That bootstrap exchange is
called **signaling**, and WebRTC deliberately leaves the transport for it up to the
application. This project uses **Socket.IO** rooms as the signaling channel.

### Components

| Layer | File | Responsibility |
| --- | --- | --- |
| Signaling server | `index.js` | Express HTTP server + Socket.IO. Serves the page and relays signaling messages between the two peers in a room. |
| View | `views/index.ejs` | Single page; hosts the local and remote `<video>` elements and loads the client scripts. |
| TURN/STUN config | `public/js/config.js` | Defines the global `turnConfig` object (ICE servers) consumed by the client. |
| WebRTC client | `public/js/main.js` | Captures local media, drives the offer/answer/ICE handshake, and renders the remote stream. |
| Styles | `public/css/styles.css` | Responsive layout for landscape (desktop) and portrait (mobile). |

The client loads three scripts, **in this order**, from `index.ejs`:

1. `/socket.io/socket.io.js` — the Socket.IO client, served automatically by the server.
2. `https://webrtc.github.io/adapter/adapter-latest.js` — the WebRTC adapter shim.
3. `js/config.js` then `js/main.js` — `config.js` **must** load first because it defines
   the global `turnConfig` that `main.js` reads as its `RTCPeerConnection` configuration.

### Signaling flow (Socket.IO)

The server keeps each room to **at most two** sockets. When a client emits
`create or join`, the server branches on how many clients are already in the room:

| Clients already in room | Server action | Events emitted |
| --- | --- | --- |
| `0` | First peer creates the room | `created` → to the creator |
| `1` | Second peer joins; room is now paired | `join` → to the room, `joined` → to the joiner, `ready` → to the room |
| `≥ 2` | Room is full; join refused | `full` → to the requester |

All subsequent offer/answer/ICE traffic is sent as generic **`message`** events that the
server rebroadcasts to the *other* socket in the room (`socket.in(room).emit('message', …)`).

A complete catalogue of every event — trigger, payload, handler, and direction — lives in
**[docs/signaling-protocol.md](docs/signaling-protocol.md)**.

### WebRTC negotiation sequence

The diagram below traces a full successful call between **Peer A** (initiator, joins
first) and **Peer B** (joiner), all relayed by the **Server**.

```
 Peer A (initiator)              Server                 Peer B (joiner)
        |                          |                          |
        |--- create or join ------>|                          |
        |<-------- created --------|                          |
        |  (isInitiator = true)    |                          |
        |  getUserMedia → gotStream|                          |
        |                          |                          |
        |                          |<------ create or join ---|
        |<-------- join -----------|                          |   (A: isChannelReady=true)
        |                          |------- joined ---------->|   (B: isChannelReady=true)
        |<-------- ready ----------|------- ready ----------->|   (no client handler; see quirks)
        |                          |  getUserMedia → gotStream|
        |                          |<--- message:"got user    |
        |<-- message:"got user ----|       media" -----------|
        |     media"               |                          |
        |  maybeStart()→createOffer|                          |
        |--- message:{offer} ----->|------ message:{offer} -->|
        |                          |        maybeStart() + setRemoteDescription
        |                          |                doAnswer()|
        |<-- message:{answer} -----|<----- message:{answer} --|
        |  setRemoteDescription    |                          |
        |                          |                          |
        |<== message:{candidate} ==|== message:{candidate} ==>|  (ICE trickling, both ways)
        |                          |                          |
        |<=========== direct P2P media (SRTP) =================>|
        |                          |                          |
        |  window unload / hangup  |                          |
        |--- message:"bye" ------->|------ message:"bye" ---->|
        |                          |     handleRemoteHangup() |
```

Key client-side state flags in `main.js` that gate this sequence:

- `isInitiator` — set `true` on `created`; only the initiator calls `doCall()` (creates the offer).
- `isChannelReady` — set `true` on `join`/`joined`; required before a peer connection is built.
- `isStarted` — guards `maybeStart()` so the `RTCPeerConnection` is created exactly once.
- `localStream` — must exist (camera/mic granted) before negotiation can begin.

`maybeStart()` only proceeds when `!isStarted && localStream && isChannelReady`, which is
why negotiation is kicked off by the `"got user media"` message rather than immediately on join.

---

## Getting started

### Prerequisites

- [Node.js](https://nodejs.org/) (with `npm`).
- A modern browser with WebRTC support (Chrome, Firefox, Edge, Safari).
- Camera and microphone access. **Note:** `getUserMedia` requires a *secure context* —
  it works on `http://localhost` during development, but any non-localhost host **must**
  be served over **HTTPS**.

### Run locally

```bash
npm install        # install dependencies
npm start          # runs `node index.js`
```

Then open <http://localhost:8000>. You will be prompted for a room name. To test a real
call, open the **same room name** in a second tab/window (or a second device — see
[deployment notes](docs/deployment.md) for testing across devices over your LAN/HTTPS).

The listening port is taken from the `PORT` environment variable and falls back to `8000`:

```bash
PORT=3000 npm start   # serve on http://localhost:3000
```

For production deployment (including platforms that inject `PORT`, such as Heroku) and the
full Xirsys credential walkthrough, see **[docs/deployment.md](docs/deployment.md)**.

---

## TURN / STUN configuration

To traverse NATs and firewalls, WebRTC needs **STUN** servers (to discover public
addresses) and, when a direct path is impossible, **TURN** servers (to relay media). These
are configured client-side in **`public/js/config.js`**, which defines a single global:

```js
turnConfig = {
  iceServers: [
    { urls: [ "stun:bn-turn1.xirsys.com" ] },
    {
      username:   "<your-xirsys-username>",
      credential: "<your-xirsys-credential>",
      urls: [
        "turn:bn-turn1.xirsys.com:80?transport=udp",
        "turn:bn-turn1.xirsys.com:3478?transport=udp",
        "turn:bn-turn1.xirsys.com:80?transport=tcp",
        "turn:bn-turn1.xirsys.com:3478?transport=tcp",
        "turns:bn-turn1.xirsys.com:443?transport=tcp",
        "turns:bn-turn1.xirsys.com:5349?transport=tcp"
      ]
    }
  ]
}
```

`main.js` reads this object directly (`var pcConfig = turnConfig;`) and passes it to
`new RTCPeerConnection(pcConfig)`.

### Obtaining credentials from Xirsys

This project uses [Xirsys](https://xirsys.com/) as the TURN/STUN provider. **Do not rely on
the credentials checked into the repository** — they are illustrative, are rate-limited,
and may have expired.

1. Go to <https://xirsys.com/> and **sign up**, then log in.
2. Click the **`+`** next to your application (e.g. `MyFirstApp`).
3. Click the **`Static TURN Credentials`** button (below *Account Type*).
4. Accept the warning by clicking the **`+`** that appears.
5. Copy the generated block (it begins with `iceServers`) and paste it into
   `public/js/config.js`, assigning it to `turnConfig` exactly as shown above.

> **Security note:** `config.js` is delivered to the browser, so any credentials placed
> there are visible to every client. Static credentials are convenient for demos; for
> production, prefer Xirsys's **REST API** to issue short-lived, per-session credentials.
> See [docs/deployment.md](docs/deployment.md#turn--stun-credentials-xirsys) for details.

---

## Project structure

```
videoChat-WebFrontend/
├── index.js                # Express + Socket.IO signaling server (entry point)
├── package.json            # Dependencies and the `start` script
├── README.md               # This file
├── docs/
│   ├── signaling-protocol.md   # Full Socket.IO event reference
│   └── deployment.md           # Local & production deployment + Xirsys setup
├── views/
│   └── index.ejs           # Single-page template with the two <video> elements
└── public/                 # Static assets served at the web root
    ├── css/
    │   └── styles.css      # Responsive styles (landscape / portrait)
    └── js/
        ├── config.js       # Global `turnConfig` — ICE (STUN/TURN) servers
        └── main.js         # WebRTC client: media capture + signaling handlers
```

---

## Further documentation

- **[docs/signaling-protocol.md](docs/signaling-protocol.md)** — every Socket.IO event
  exchanged between client and server, with payloads and data-flow direction.
- **[docs/deployment.md](docs/deployment.md)** — local development, production deployment,
  the `PORT` variable, and the Xirsys TURN/STUN credential workflow.
- Inline **JSDoc** comments in `index.js` and `public/js/main.js` document the server
  handlers and the WebRTC functions at the source level.

---

## Known quirks & limitations

These are documented for accuracy; they reflect the current behaviour of the code rather
than recommendations.

- **Two participants only.** A third client to join a room receives `full` and is not connected.
- **Socket.IO 1.x.** The server depends on `socket.io@^1.2.0` and uses the 1.x adapter API
  (`io.sockets.adapter.rooms[room]`). Upgrading Socket.IO would require rewriting the
  room-counting logic in `index.js`.
- **`ready` is emitted but unused.** The server emits `ready` to the room when it becomes
  paired, but the client has no `ready` handler; channel-readiness is instead driven by the
  `join`/`joined` events.
- **Hang-up travels over `message`, not `bye`.** The server defines a `bye` socket handler,
  but it only logs to the server console. The actual hang-up is sent by the client as a
  `message` event with the payload string `"bye"` (on `hangup()` / window unload), which the
  remote peer handles via `handleRemoteHangup()`.
- **Legacy WebRTC media API.** The client uses `addStream` / `onaddstream`, which are
  deprecated in favour of `addTrack` / `ontrack`; they continue to work via `adapter.js`.
- **No automatic disconnect cleanup.** The server does not notify the room when a socket
  disconnects, so clean teardown relies on the browser firing `window.onbeforeunload`.
