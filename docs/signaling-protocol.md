# Socket.IO 信令协议文档

本文档详细描述了 WebRTC 视频聊天应用中客户端与服务端之间所有 Socket.IO 事件的定义、触发条件、携带参数、处理逻辑和数据流向。

---

## 目录

- [概述](#概述)
- [连接生命周期](#连接生命周期)
- [客户端 → 服务端 事件](#客户端--服务端-事件)
  - [`create or join`](#create-or-join)
  - [`message`](#message-客户端发送)
  - [`ipaddr`](#ipaddr)
  - [`bye`](#bye)
- [服务端 → 客户端 事件](#服务端--客户端-事件)
  - [`created`](#created)
  - [`joined`](#joined)
  - [`join`](#join)
  - [`full`](#full)
  - [`ready`](#ready)
  - [`log`](#log)
  - [`message`](#message-服务端转发)
  - [`ipaddr`](#ipaddr-响应)
- [信令消息类型（message 载荷）](#信令消息类型message-载荷)
  - [`got user media`](#got-user-media)
  - [`offer`](#offer)
  - [`answer`](#answer)
  - [`candidate`](#candidate)
  - [`bye`（消息体）](#bye-消息体)
- [完整信令时序图](#完整信令时序图)

---

## 概述

信令是 WebRTC 连接建立的关键环节。由于 WebRTC 本身不定义信令传输协议，本项目使用 **Socket.IO** 作为信令通道，在客户端与服务端之间交换 SDP（Session Description Protocol）和 ICE（Interactive Connectivity Establishment）信息。

**设计原则：**

- 服务端仅作为**信令中继**，不解析 SDP/ICE 内容
- 房间最大容量为 **2 个客户端**
- 使用 Socket.IO 内置 Room 机制隔离不同聊天房间

---

## 连接生命周期

```
客户端连接
    │
    ▼
输入房间名 → emit('create or join', room)
    │
    ▼
┌──────────────────────────────────┐
│  服务端判断房间内客户端数量        │
│  ├─ 0 个 → emit('created')       │  ← 第一个客户端，成为 Initiator
│  ├─ 1 个 → emit('join'+'joined') │  ← 第二个客户端，加入房间
│  └─ ≥2 个 → emit('full')         │  ← 房间已满，拒绝加入
└──────────────────────────────────┘
    │
    ▼
媒体采集 → SDP 交换 → ICE 候选交换 → P2P 连接建立
    │
    ▼
任一客户端离开 → emit('bye') / 窗口关闭
```

---

## 客户端 → 服务端 事件

### `create or join`

客户端在用户输入房间名后触发此事件，请求创建或加入指定房间。

| 属性 | 值 |
|------|-----|
| **触发时机** | 页面加载后，用户通过 `prompt()` 输入房间名 |
| **携带参数** | `room` (string) — 房间名称 |
| **发送方式** | `socket.emit('create or join', room)` |

**服务端处理逻辑：**

```javascript
socket.on('create or join', function(room) {
    // 1. 查询房间内现有客户端数量
    // 2. 根据数量执行不同逻辑：
    //    - 0 个：当前客户端创建房间，成为 Initiator
    //    - 1 个：当前客户端加入房间，触发信令交换
    //    - ≥2 个：房间已满，拒绝加入
});
```

**服务端响应（按场景）：**

| 房间人数 | 对发起者响应 | 对房间内其他人响应 |
|----------|-------------|-------------------|
| 0 | `created` | — |
| 1 | `joined` | `join` → `ready` |
| ≥2 | `full` | — |

---

### `message`（客户端发送）

客户端通过此事件向房间内其他客户端发送信令消息。消息内容由 WebRTC 协议栈生成。

| 属性 | 值 |
|------|-----|
| **触发时机** | 需要发送 SDP offer/answer、ICE candidate 或控制消息时 |
| **携带参数** | `message` (string \| object) — 消息内容；`room` (string) — 目标房间名 |
| **发送方式** | `socket.emit('message', message, room)` |

**服务端处理逻辑：**

```javascript
socket.on('message', function(message, room) {
    // 1. 记录日志
    // 2. 将消息广播到房间内其他客户端
    socket.in(room).emit('message', message, room);
});
```

> **注意**：`socket.in(room).emit()` 会发送给房间内除发送者以外的所有客户端。

---

### `ipaddr`

客户端请求获取服务器的 IPv4 地址。

| 属性 | 值 |
|------|-----|
| **触发时机** | 客户端需要获取服务器 IP 地址时（当前代码中未使用） |
| **携带参数** | 无 |
| **发送方式** | `socket.emit('ipaddr')` |

**服务端处理逻辑：**

```javascript
socket.on('ipaddr', function() {
    // 遍历服务器网络接口，返回所有非回环 IPv4 地址
});
```

---

### `bye`

客户端主动通知服务端自己即将离开。

| 属性 | 值 |
|------|-----|
| **触发时机** | 用户手动挂断或关闭窗口时 |
| **携带参数** | 无 |
| **发送方式** | `socket.emit('bye')` |

**服务端处理逻辑：**

```javascript
socket.on('bye', function() {
    console.log('received bye');
    // 当前仅记录日志，不执行额外操作
});
```

> **注意**：`bye` 同时在 `message` 事件中以字符串消息形式发送（见 [`bye`（消息体）](#bye-消息体)），两者用途不同。Socket 事件的 `bye` 通知服务端；消息体的 `bye` 通知对端客户端。

---

## 服务端 → 客户端 事件

### `created`

通知客户端其已成功创建房间，成为房间 Initiator。

| 属性 | 值 |
|------|-----|
| **触发条件** | 房间为空（0 个客户端）时，第一个客户端加入 |
| **携带参数** | `room` (string) — 房间名称；`socketId` (string) — 客户端 Socket ID |
| **接收方** | 仅发送者 |

**客户端处理逻辑：**

```javascript
socket.on('created', function(room) {
    isInitiator = true;  // 标记为 Initiator，后续将发起 Offer
});
```

---

### `joined`

通知客户端其已成功加入已有房间。

| 属性 | 值 |
|------|-----|
| **触发条件** | 房间已有 1 个客户端时，新客户端加入 |
| **携带参数** | `room` (string) — 房间名称；`socketId` (string) — 客户端 Socket ID |
| **接收方** | 仅发送者（新加入的客户端） |

**客户端处理逻辑：**

```javascript
socket.on('joined', function(room) {
    isChannelReady = true;  // 标记信令通道就绪
});
```

---

### `join`

通知房间内的 Initiator 有新客户端请求加入。

| 属性 | 值 |
|------|-----|
| **触发条件** | 房间已有 1 个客户端时，新客户端加入 |
| **携带参数** | `room` (string) — 房间名称 |
| **接收方** | 房间内所有客户端（`io.sockets.in(room).emit()`） |

**客户端处理逻辑：**

```javascript
socket.on('join', function(room) {
    isChannelReady = true;  // Initiator 得知有对端加入，信令通道就绪
});
```

---

### `full`

通知客户端房间已满，无法加入。

| 属性 | 值 |
|------|-----|
| **触发条件** | 房间已有 ≥2 个客户端 |
| **携带参数** | `room` (string) — 房间名称 |
| **接收方** | 仅发送者（被拒绝的客户端） |

**客户端处理逻辑：**

```javascript
socket.on('full', function(room) {
    console.log('Room ' + room + ' is full');
    // 当前仅打印日志，无 UI 提示
});
```

---

### `ready`

通知房间内所有客户端双方已就绪，可以开始信令交换。

| 属性 | 值 |
|------|-----|
| **触发条件** | 第二个客户端成功加入房间后 |
| **携带参数** | 无 |
| **接收方** | 房间内所有客户端 |

> **注意**：当前客户端代码未监听 `ready` 事件。信令就绪通过 `joined` / `join` 事件和 `"got user media"` 消息配合实现。

---

### `log`

服务端向客户端发送调试日志消息。

| 属性 | 值 |
|------|-----|
| **触发条件** | 服务端在处理 `create or join`、`message` 等事件时 |
| **携带参数** | `array` (Array) — 日志消息数组，第一个元素为 `'Message from server:'` |
| **接收方** | 触发日志的客户端 |

**客户端处理逻辑：**

```javascript
socket.on('log', function(array) {
    console.log.apply(console, array);
});
```

---

### `message`（服务端转发）

服务端将客户端发送的信令消息转发给房间内其他客户端。

| 属性 | 值 |
|------|-----|
| **触发条件** | 收到客户端 `message` 事件后 |
| **携带参数** | `message` (string \| object) — 原始消息内容；`room` (string) — 房间名 |
| **接收方** | 房间内除发送者外的所有客户端 |

---

### `ipaddr`（响应）

服务端返回服务器的 IPv4 地址。

| 属性 | 值 |
|------|-----|
| **触发条件** | 收到客户端 `ipaddr` 事件后 |
| **携带参数** | `address` (string) — 服务器 IPv4 地址（非 127.0.0.1） |
| **接收方** | 请求 IP 的客户端 |

---

## 信令消息类型（message 载荷）

以下消息通过 `message` 事件在客户端之间传递，由 WebRTC 协议栈生成和消费。

### `got user media`

| 属性 | 值 |
|------|-----|
| **类型** | `string`（固定值 `"got user media"`） |
| **发送时机** | 客户端成功获取本地媒体流（摄像头+麦克风）后 |
| **接收方处理** | 调用 `maybeStart()` 检查是否可以开始 WebRTC 连接 |

**数据流：**

```
Client A: navigator.mediaDevices.getUserMedia() 成功
    → sendMessage('got user media', room)
    → Server 转发
    → Client B 收到 → maybeStart()
```

---

### `offer`

| 属性 | 值 |
|------|-----|
| **类型** | `object` — `{ type: 'offer', sdp: string }` |
| **发送时机** | Initiator 调用 `pc.createOffer()` 成功后 |
| **接收方处理** | 非 Initiator 设置远端描述 → 创建 Answer |

**数据流：**

```
Initiator: pc.createOffer()
    → setLocalAndSendMessage(sessionDescription)
    → socket.emit('message', { type: 'offer', sdp: '...' }, room)
    → Server 转发
    → Joiner 收到 → pc.setRemoteDescription(offer) → doAnswer()
```

---

### `answer`

| 属性 | 值 |
|------|-----|
| **类型** | `object` — `{ type: 'answer', sdp: string }` |
| **发送时机** | Joiner 调用 `pc.createAnswer()` 成功后 |
| **接收方处理** | Initiator 设置远端描述，完成 SDP 协商 |

**数据流：**

```
Joiner: pc.createAnswer()
    → setLocalAndSendMessage(sessionDescription)
    → socket.emit('message', { type: 'answer', sdp: '...' }, room)
    → Server 转发
    → Initiator 收到 → pc.setRemoteDescription(answer)
```

---

### `candidate`

| 属性 | 值 |
|------|-----|
| **类型** | `object` — `{ type: 'candidate', label: number, id: string, candidate: string }` |
| **发送时机** | 每次 `RTCPeerConnection` 发现新的 ICE 候选地址时 |
| **接收方处理** | 将候选地址添加到 `RTCPeerConnection` |

**字段说明：**

| 字段 | 来源 | 含义 |
|------|------|------|
| `type` | 固定值 `'candidate'` | 消息类型标识 |
| `label` | `event.candidate.sdpMLineIndex` | SDP 媒体描述行索引 |
| `id` | `event.candidate.sdpMid` | SDP 媒体描述标识 |
| `candidate` | `event.candidate.candidate` | ICE 候选地址字符串 |

**数据流：**

```
Client: pc.onicecandidate 触发
    → sendMessage({ type: 'candidate', label, id, candidate }, room)
    → Server 转发
    → Peer 收到 → new RTCIceCandidate() → pc.addIceCandidate()
```

---

### `bye`（消息体）

| 属性 | 值 |
|------|-----|
| **类型** | `string`（固定值 `"bye"`） |
| **发送时机** | 用户关闭窗口（`window.onbeforeunload`）或手动挂断 |
| **接收方处理** | 调用 `handleRemoteHangup()` → 关闭 PeerConnection |

**数据流：**

```
Client A: window.onbeforeunload / hangup()
    → sendMessage('bye', room)
    → Server 转发
    → Client B 收到 → handleRemoteHangup() → stop()
```

---

## 完整信令时序图

以下时序图展示了两个客户端从连接到 P2P 通话建立的完整信令流程：

```
Client A (Initiator)          Server                  Client B (Joiner)
       │                        │                          │
       │── create or join ─────►│                          │
       │◄── created ────────────│                          │
       │                        │                          │
  getUserMedia()                │                     getUserMedia()
       │                        │                          │
       │── msg:"got user media"►│                          │
       │                        │                          │
       │                        │◄── create or join ───────│
       │◄── join ───────────────│                          │
       │                        │──── joined ─────────────►│
       │                        │──── ready ──────────────►│
       │                        │                          │
       │                        │◄── msg:"got user media" ─│
       │◄── msg:"got user media"│                          │
       │                        │                          │
  maybeStart()                  │                          │
  createPeerConnection()        │                          │
  createOffer()                 │                          │
       │                        │                          │
       │── msg:offer ──────────►│──── msg:offer ──────────►│
       │                        │                     maybeStart()
       │                        │                     createPeerConnection()
       │                        │                     setRemoteDescription()
       │                        │                     createAnswer()
       │                        │                          │
       │◄── msg:answer ────────│◄── msg:answer ───────────│
       │                        │                          │
  setRemoteDescription()        │                          │
       │                        │                          │
       │◄─ msg:candidate ──────►│◄── msg:candidate ──────►│
       │◄─ msg:candidate ──────►│◄── msg:candidate ──────►│
       │                        │                          │
       │═══════ P2P 音视频流建立 ═══════════════════════════│
       │                        │                          │
```

---

## 状态机说明

客户端在连接生命周期中维护以下状态变量：

| 变量 | 类型 | 说明 |
|------|------|------|
| `isInitiator` | `boolean` | 是否为房间创建者（Initiator），决定是否发起 Offer |
| `isChannelReady` | `boolean` | 信令通道是否就绪（对端已加入） |
| `isStarted` | `boolean` | WebRTC PeerConnection 是否已创建 |
| `localStream` | `MediaStream` | 本地音视频流 |
| `remoteStream` | `MediaStream` | 远端音视频流 |
| `pc` | `RTCPeerConnection` | WebRTC 对等连接实例 |

**状态转换图：**

```
                     created
              ┌─────────────────► isInitiator = true
              │
    connect ──┤
              │     joined / join
              └─────────────────► isChannelReady = true
                                        │
                    getUserMedia()      │
                         │              │
                         ▼              ▼
                   maybeStart() ──► isStarted = true
                                        │
                                  createPeerConnection()
                                        │
                             ┌──────────┴──────────┐
                             │ Initiator           │ Joiner
                             ▼                     ▼
                        doCall()              doAnswer()
                             │                     │
                             └──────┬──────────────┘
                                    ▼
                              P2P 连接建立
                                    │
                              bye / 窗口关闭
                                    ▼
                                  stop()
```
