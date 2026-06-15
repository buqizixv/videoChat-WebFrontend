# WebRTC Video Chat Application

基于 WebRTC 的实时点对点视频聊天 Web 应用。通过浏览器直接建立音视频连接，服务端仅负责信令交换，不中转任何媒体数据。

> 每个房间最多支持 **2 人**同时通话。

---

## 目录

- [技术架构](#技术架构)
  - [整体架构](#整体架构)
  - [WebRTC 信令流程](#webrtc-信令流程)
  - [Socket.IO 通信机制](#socketio-通信机制)
- [安装与运行](#安装与运行)
  - [前置要求](#前置要求)
  - [安装步骤](#安装步骤)
  - [运行应用](#运行应用)
- [TURN/STUN 配置指南](#turnstun-配置指南)
- [项目目录结构](#项目目录结构)
- [环境变量](#环境变量)
- [浏览器兼容性](#浏览器兼容性)
- [相关文档](#相关文档)

---

## 技术架构

### 整体架构

```
┌─────────────┐                          ┌─────────────┐
│  Browser A  │                          │  Browser B  │
│  (Initiator)│                          │  (Joiner)   │
│             │                          │             │
│  ┌───────┐  │    HTTP/WebSocket        │  ┌───────┐  │
│  │main.js│──┼──────────────────────────┼──│main.js│  │
│  └───┬───┘  │                          │  └───┬───┘  │
│      │      │                          │      │      │
│  ┌───▼────┐ │    WebRTC (P2P)          │ ┌────▼───┐  │
│  │RTCPeer │◄├──────────────────────────►│RTCPeer │  │
│  │Connect.│ │   STUN/TURN (Xirsys)     │ Connect.│  │
│  └────────┘ │                          │ └────────┘  │
└──────┬──────┘                          └──────┬──────┘
       │                                        │
       │         Socket.IO Signaling            │
       └────────────────┬───────────────────────┘
                        │
                  ┌─────▼─────┐
                  │  index.js │
                  │ (Express +│
                  │ Socket.IO)│
                  └───────────┘
```

**核心组件：**

| 组件 | 技术栈 | 职责 |
|------|--------|------|
| 信令服务器 | Express + Socket.IO | 房间管理、SDP/ICE 信令转发 |
| 客户端 | 原生 JavaScript | 媒体采集、WebRTC 连接管理 |
| 模板引擎 | EJS | 渲染 HTML 页面 |
| ICE 服务器 | Xirsys (TURN/STUN) | NAT 穿透、中继候选地址 |

### WebRTC 信令流程

本项目的 WebRTC 连接建立流程如下：

```
Peer A (Initiator)              Signaling Server              Peer B (Joiner)
       │                              │                              │
       │──── create or join ─────────►│                              │
       │◄──── created ───────────────│                              │
       │                              │◄──── create or join ────────│
       │◄──── join ──────────────────│                              │
       │                              │──── joined ────────────────►│
       │◄──── ready ─────────────────│──── ready ─────────────────►│
       │                              │                              │
       │──── "got user media" ───────►│──── "got user media" ──────►│
       │◄──── "got user media" ──────│◄──── "got user media" ──────│
       │                              │                              │
       │  ┌─ maybeStart() ─┐          │                              │
       │  │ createPeerConn │          │                              │
       │  │ createOffer()  │          │                              │
       │  └────────────────┘          │                              │
       │──── offer (SDP) ────────────►│──── offer (SDP) ───────────►│
       │                              │                              │
       │                              │  ┌─ maybeStart() ─┐         │
       │                              │  │ createPeerConn │         │
       │                              │  │ setRemote()    │         │
       │                              │  │ createAnswer() │         │
       │                              │  └────────────────┘         │
       │◄──── answer (SDP) ──────────│◄──── answer (SDP) ──────────│
       │                              │                              │
       │◄──── ICE candidates ────────►│◄──── ICE candidates ───────►│
       │                              │                              │
       │════════ P2P Media Stream ══════════════════════════════════►│
```

**关键阶段说明：**

1. **房间协商**：通过 `create or join` 事件确定角色（Initiator / Joiner）
2. **媒体就绪通知**：双方各自获取本地媒体流后，发送 `"got user media"` 消息通知对端
3. **Offer/Answer 交换**：Initiator 创建 Offer → Joiner 收到后创建 Answer → 双方设置 SDP
4. **ICE 候选交换**：双方通过信令服务器交换 ICE 候选地址，完成 NAT 穿透
5. **P2P 连接建立**：WebRTC 直接在浏览器间传输音视频流

### Socket.IO 通信机制

- **传输层**：Socket.IO 基于 WebSocket（自动降级为 HTTP 长轮询），提供双向实时通信
- **房间模型**：使用 Socket.IO 内置的 Room 机制，每个聊天房间对应一个 Socket.IO Room
- **信令转发**：服务端通过 `socket.in(room).emit()` 将消息广播到房间内其他客户端
- **事件驱动**：客户端与服务端通过自定义事件名（如 `message`、`created`、`joined`）交换信令

---

## 安装与运行

### 前置要求

- **Node.js** >= 10.x
- **npm** >= 6.x
- 现代浏览器（Chrome、Firefox、Edge、Safari）
- 摄像头和麦克风（需浏览器授权）

### 安装步骤

```bash
# 1. 克隆仓库
git clone https://github.com/webtutsplus/videoChat-WebFrontend.git
cd videoChat-WebFrontend

# 2. 安装依赖
npm install
```

### 运行应用

**开发模式：**

```bash
node index.js
```

应用默认监听 `http://localhost:8000`。

**指定端口：**

```bash
PORT=3000 node index.js
```

**生产环境（推荐）：**

```bash
export NODE_ENV=production
export PORT=80
node index.js
```

**访问方式：**

1. 浏览器打开 `http://localhost:8000`
2. 输入房间名称（如 `test-room`）
3. 在另一浏览器窗口/设备打开相同地址，输入相同房间名即可建立通话

> **注意**：WebRTC 要求 HTTPS 或 localhost 才能获取媒体设备。生产环境部署必须配置 SSL 证书。

---

## TURN/STUN 配置指南

项目使用 [Xirsys](https://xirsys.com/) 提供的 TURN/STUN 服务进行 NAT 穿透。配置文件位于 `public/js/config.js`。

### 获取 Xirsys 凭证

1. 前往 [https://xirsys.com/](https://xirsys.com/) 注册账号
2. 登录后，在 Dashboard 中找到 `MyFirstApp`，点击旁边的 `+` 按钮
3. 点击 **Account Type** 下方的 `static TURN Credentials` 按钮
4. 在弹出的警告提示中点击 `+` 确认
5. 复制生成的配置文本（以 `iceservers` 开头）

### 配置步骤

将复制的配置粘贴到 `public/js/config.js` 中，替换现有内容：

```javascript
turnConfig = {
    iceServers: [
        {
            urls: ["stun:bn-turn1.xirsys.com"]
        },
        {
            username: "<your-username>",
            credential: "<your-credential>",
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
};
```

> **安全提示**：`config.js` 已在 `.gitignore` 中被注释（即会被提交到仓库）。生产环境中请勿将真实凭证提交到代码仓库，建议通过环境变量注入或构建时替换。

---

## 项目目录结构

```
videoChat-WebFrontend/
├── index.js                 # Express 服务器 + Socket.IO 信令处理
├── package.json             # 项目依赖与脚本配置
├── .gitignore               # Git 忽略规则
├── README.md                # 项目说明文档（本文件）
├── public/                  # 静态资源目录
│   ├── css/
│   │   └── styles.css       # 页面样式（响应式布局）
│   └── js/
│       ├── config.js        # TURN/STUN 服务器配置（需自行填写凭证）
│       └── main.js          # 客户端核心逻辑（WebRTC + 信令处理）
└── views/
    └── index.ejs            # EJS 页面模板
docs/
├── signaling-protocol.md    # Socket.IO 信令协议详细文档
└── deployment.md            # 部署指南文档
```

---

## 环境变量

| 变量名 | 默认值 | 说明 |
|--------|--------|------|
| `PORT` | `8000` | 服务器监听端口 |

---

## 浏览器兼容性

| 浏览器 | 最低版本 | 备注 |
|--------|----------|------|
| Chrome | 56+ | 完整支持 |
| Firefox | 44+ | 完整支持 |
| Edge | 79+（Chromium） | 完整支持 |
| Safari | 11+ | 部分 API 差异 |

本项目使用 [WebRTC adapter.js](https://github.com/webrtcHacks/adapter) 处理跨浏览器兼容性。

---

## 相关文档

- [信令协议文档](docs/signaling-protocol.md) — Socket.IO 事件详细定义与数据流
- [部署指南](docs/deployment.md) — 本地开发与生产环境部署说明
