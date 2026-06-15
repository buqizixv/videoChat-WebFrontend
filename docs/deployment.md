# Deployment Guide

This guide covers running the WebRTC video chat app in **local development** and in
**production**, the environment variables it honours, and how to obtain **TURN/STUN
credentials** from Xirsys.

- **Runtime:** Node.js (Express + Socket.IO).
- **Entry point:** `index.js` (`npm start` runs `node index.js`).
- **Build step:** none — static assets in `public/` are served as-is; the page is an EJS
  view in `views/`.

---

## 1. Local development

### Install and run

```bash
npm install     # install express, ejs, socket.io
npm start       # equivalent to: node index.js
```

Open <http://localhost:8000> and enter a room name when prompted. To place a call, open the
**same room name** in a second browser tab, window, or device.

### Port configuration

The server binds to the port from the `PORT` environment variable, defaulting to `8000`:

```js
// index.js
server.listen(process.env.PORT || 8000);
```

Override it per run:

```bash
# macOS / Linux / Git Bash
PORT=3000 npm start

# Windows PowerShell
$env:PORT=3000; npm start

# Windows cmd.exe
set PORT=3000 && npm start
```

### Secure-context requirement (important for testing)

`navigator.mediaDevices.getUserMedia()` — used to capture the camera and microphone — is
only available in a **secure context**. In practice:

- `http://localhost` (and `http://127.0.0.1`) **is** treated as secure, so single-machine
  testing over plain HTTP works.
- Any **other** host (a LAN IP like `http://192.168.x.x`, or a public domain) **must** be
  served over **HTTPS**, or `getUserMedia` will fail and no local video will appear.

#### Testing across two devices locally

Because a LAN IP is not a secure context, use one of:

- **A tunneling service** that provides an HTTPS URL, e.g.:
  ```bash
  npx localtunnel --port 8000
  # or: ngrok http 8000
  ```
  Open the generated `https://…` URL on both devices.
- **A local HTTPS reverse proxy** (e.g. Caddy, or nginx with a self-signed certificate) in
  front of the app on port `8000`.

> TURN/STUN is still required for the actual media path when the two devices cannot reach
> each other directly (different networks, symmetric NAT). See [section 3](#3-turn--stun-credentials-xirsys).

---

## 2. Production deployment

The app is a standard Node web process. Any host that can run Node and route HTTP(S) to it
will work. The two hard requirements are:

1. **Serve over HTTPS.** Browsers require a secure context for `getUserMedia`, and most
   TURN setups expect secure origins. Terminate TLS at a load balancer / reverse proxy or
   at the platform layer.
2. **Respect `PORT`.** Many platforms (Heroku, Render, Railway, Fly.io, etc.) inject the
   port to listen on via `PORT`. The code already reads it, so no change is needed.

### Generic deployment steps

```bash
npm install --production   # install runtime dependencies
npm start                  # node index.js — listens on $PORT (or 8000)
```

Put the app behind your platform's HTTPS endpoint or your own reverse proxy. WebSocket
upgrades must be allowed end-to-end, since Socket.IO relies on them — most proxies need
explicit WebSocket pass-through (e.g. nginx `proxy_set_header Upgrade $http_upgrade;` and
`proxy_set_header Connection "upgrade";`).

### PaaS that uses a `Procfile` (e.g. Heroku)

The project's historical deployment was on Heroku. Platforms of that style start the
process from a `Procfile`. If one is required, add a file named `Procfile` at the repo root:

```
web: node index.js
```

No other change is needed: the platform sets `PORT`, and `index.js` already binds to it.

### Process management (self-hosted VM)

When running on your own server, keep the process alive and run it behind a TLS-terminating
reverse proxy. For example, with a process manager:

```bash
npm install -g pm2
pm2 start index.js --name videochat
pm2 save
```

Then proxy HTTPS traffic (port 443) to the app's `PORT`, forwarding WebSocket upgrades.

### Environment variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `8000` | TCP port the HTTP/Socket.IO server listens on. Usually set by the hosting platform. |

There are no other server-side environment variables. **TURN/STUN credentials are
client-side**, configured in `public/js/config.js` (next section) rather than via env vars.

---

## 3. TURN / STUN credentials (Xirsys)

WebRTC needs **STUN** servers to discover a peer's public address and **TURN** servers to
relay media when a direct peer-to-peer path is impossible (e.g. behind symmetric NAT). This
project uses [Xirsys](https://xirsys.com/) as the provider, configured in
**`public/js/config.js`**:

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

`public/js/main.js` consumes this global directly:

```js
var pcConfig = turnConfig;
// ...
pc = new RTCPeerConnection(pcConfig);
```

`config.js` is loaded **before** `main.js` in `views/index.ejs`, which is what makes the
global available.

### Obtaining static credentials

> **Do not ship the credentials checked into the repository.** They are illustrative,
> rate-limited, and may have expired. Generate your own.

1. Go to <https://xirsys.com/> and **sign up**, then log in to your account.
2. Click the **`+`** next to your application (the default is `MyFirstApp`).
3. Click the **`Static TURN Credentials`** button, located below *Account Type*.
4. Accept the warning by clicking the **`+`** that appears immediately after.
5. Copy the generated block — it begins with `iceServers` — and paste it into
   `public/js/config.js`, assigning it to the `turnConfig` variable exactly as shown above.
6. Restart / redeploy so the new `config.js` is served, then verify a call connects
   (watch the browser console for ICE candidate logs from `handleIceCandidate`).

### Security considerations

- **`config.js` is public.** It is delivered to every browser, so any credential placed in
  it is exposed to all clients. Treat static TURN credentials as low-trust.
- **Prefer ephemeral credentials in production.** Xirsys offers a **REST API** that issues
  short-lived, per-session TURN credentials. For a hardened deployment, fetch them from your
  server at call setup time and inject them into the client instead of hard-coding them in
  `config.js`. (This requires adding a small server endpoint and a client fetch; it is not
  part of the current codebase.)
- **Rotate credentials** if they are ever committed to version control or otherwise leaked.

### Verifying TURN connectivity

- Open the browser console — `main.js` logs each ICE candidate (`icecandidate event:`).
  Candidates of type `relay` indicate TURN is in use.
- For an isolated check, paste your `iceServers` into the
  [Trickle ICE test page](https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/)
  and confirm you receive `relay` candidates.

---

## Deployment checklist

- [ ] `npm install` succeeds on the target host.
- [ ] App started via `npm start` (or `Procfile` / process manager).
- [ ] Served over **HTTPS** (required for `getUserMedia` on non-localhost hosts).
- [ ] Reverse proxy / platform forwards **WebSocket** upgrades for Socket.IO.
- [ ] `PORT` honoured (set by platform, or default `8000` behind a proxy).
- [ ] Fresh **Xirsys** credentials in `public/js/config.js` (not the repo defaults).
- [ ] A two-party call connects and shows remote video on both ends.
