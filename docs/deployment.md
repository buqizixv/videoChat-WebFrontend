# 部署指南

本文档说明如何在本地开发环境和生产环境中部署 WebRTC 视频聊天应用。

---

## 目录

- [本地开发环境](#本地开发环境)
  - [环境要求](#环境要求)
  - [安装](#安装)
  - [启动开发服务器](#启动开发服务器)
  - [本地测试](#本地测试)
- [生产环境部署](#生产环境部署)
  - [环境变量配置](#环境变量配置)
  - [直接部署](#直接部署)
  - [使用 PM2 进程管理（推荐）](#使用-pm2-进程管理推荐)
  - [Docker 部署](#docker-部署)
  - [反向代理配置（Nginx）](#反向代理配置nginx)
- [HTTPS / SSL 配置](#https--ssl-配置)
- [TURN/STUN 服务器凭证获取](#turnstun-服务器凭证获取)
  - [Xirsys 注册与配置](#xirsys-注册与配置)
  - [凭证安全存储](#凭证安全存储)
- [常见问题排查](#常见问题排查)

---

## 本地开发环境

### 环境要求

| 依赖 | 最低版本 | 推荐版本 | 说明 |
|------|----------|----------|------|
| Node.js | 10.x | 18.x LTS | [下载地址](https://nodejs.org/) |
| npm | 6.x | 9.x | 随 Node.js 安装 |
| Git | 2.x | 最新 | 用于克隆仓库 |

### 安装

```bash
# 克隆项目
git clone https://github.com/webtutsplus/videoChat-WebFrontend.git
cd videoChat-WebFrontend

# 安装依赖
npm install
```

依赖包说明：

| 包名 | 版本 | 用途 |
|------|------|------|
| `express` | ^4.17.1 | Web 框架，处理 HTTP 请求和静态文件服务 |
| `socket.io` | ^1.2.0 | WebSocket 库，提供实时双向通信 |
| `ejs` | ^3.1.5 | 模板引擎，渲染 HTML 页面 |

### 启动开发服务器

```bash
# 使用默认端口 8000
node index.js

# 指定端口
PORT=3000 node index.js
```

启动成功后，控制台无报错输出。打开浏览器访问：

```
http://localhost:8000
```

### 本地测试

1. 打开一个浏览器窗口访问 `http://localhost:8000`
2. 在弹出的对话框中输入房间名称（如 `test`）
3. 允许浏览器访问摄像头和麦克风
4. 打开第二个浏览器窗口（或无痕模式），访问相同地址
5. 输入相同的房间名称 `test`
6. 两个窗口建立 P2P 连接后，即可看到对方的视频画面

> **提示**：`localhost` 属于 WebRTC 的安全上下文（Secure Context），无需 HTTPS 即可获取媒体设备。

---

## 生产环境部署

### 环境变量配置

| 变量名 | 类型 | 默认值 | 说明 |
|--------|------|--------|------|
| `PORT` | number | `8000` | 服务器监听端口 |
| `NODE_ENV` | string | — | 设为 `production` 启用生产模式优化 |

### 直接部署

```bash
# 设置环境变量
export NODE_ENV=production
export PORT=80

# 启动服务（需要 root 权限监听 80 端口）
sudo node index.js
```

### 使用 PM2 进程管理（推荐）

PM2 提供进程守护、自动重启和日志管理功能。

```bash
# 安装 PM2
npm install -g pm2

# 启动应用
PORT=3000 pm2 start index.js --name webrtc-video-chat

# 查看状态
pm2 status

# 查看日志
pm2 logs webrtc-video-chat

# 重启
pm2 restart webrtc-video-chat

# 设置开机自启
pm2 startup
pm2 save
```

### Docker 部署

创建 `Dockerfile`：

```dockerfile
FROM node:18-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --production

COPY . .

EXPOSE 8000

ENV NODE_ENV=production

CMD ["node", "index.js"]
```

构建与运行：

```bash
# 构建镜像
docker build -t webrtc-video-chat .

# 运行容器
docker run -d \
  --name webrtc-chat \
  -p 8000:8000 \
  -e PORT=8000 \
  webrtc-video-chat
```

### 反向代理配置（Nginx）

生产环境建议使用 Nginx 作为反向代理，处理 SSL 终止和静态文件缓存。

```nginx
server {
    listen 443 ssl;
    server_name your-domain.com;

    ssl_certificate     /etc/ssl/certs/your-cert.pem;
    ssl_certificate_key /etc/ssl/private/your-key.pem;

    # Socket.IO 需要 WebSocket 支持
    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 86400;
    }
}

server {
    listen 80;
    server_name your-domain.com;
    return 301 https://$host$request_uri;
}
```

> **关键配置**：`proxy_set_header Upgrade` 和 `proxy_set_header Connection "upgrade"` 是 Socket.IO WebSocket 正常工作所必需的。

---

## HTTPS / SSL 配置

**WebRTC 强制要求安全上下文（Secure Context）**，即除 `localhost` 外的所有地址必须使用 HTTPS。否则浏览器将拒绝访问摄像头和麦克风。

**获取 SSL 证书（Let's Encrypt 免费证书）：**

```bash
# 安装 Certbot
sudo apt install certbot python3-certbot-nginx

# 获取证书
sudo certbot --nginx -d your-domain.com

# 自动续期（Certbot 会自动配置 cron）
sudo certbot renew --dry-run
```

---

## TURN/STUN 服务器凭证获取

### Xirsys 注册与配置

项目使用 [Xirsys](https://xirsys.com/) 提供的 TURN/STUN 服务来解决 NAT 穿透问题。当两个客户端处于复杂网络环境（如对称 NAT 后）时，STUN 无法直接建立 P2P 连接，此时需要 TURN 服务器中继媒体流。

**获取步骤：**

1. **注册账号**
   - 前往 [https://xirsys.com/](https://xirsys.com/)
   - 点击 **Sign Up** 完成注册

2. **创建应用**
   - 登录后进入 Dashboard
   - 找到 `MyFirstApp`，点击旁边的 `+` 按钮

3. **获取静态 TURN 凭证**
   - 在页面中找到 **Account Type** 下方的 `static TURN Credentials` 按钮
   - 点击后会弹出警告提示，点击 `+` 确认
   - 系统生成一段以 `iceservers` 开头的配置文本

4. **配置到项目中**
   - 打开 `public/js/config.js`
   - 用生成的配置替换现有内容：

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

### 凭证安全存储

当前项目的 `.gitignore` 文件中 `# public/js/config.js` 是被注释掉的（即 config.js 会被提交到仓库）。**生产环境中务必注意以下安全事项：**

1. **不要将真实凭证提交到 Git 仓库**
2. 推荐的凭证管理方式：

**方案 A：构建时注入**

在构建脚本中从环境变量生成 config.js：

```bash
# deploy.sh
cat > public/js/config.js << EOF
turnConfig = {
    iceServers: [
        { urls: ["stun:${STUN_SERVER}"] },
        {
            username: "${TURN_USERNAME}",
            credential: "${TURN_CREDENTIAL}",
            urls: [
                "turn:${TURN_SERVER}:80?transport=udp",
                "turn:${TURN_SERVER}:3478?transport=tcp",
                "turns:${TURN_SERVER}:443?transport=tcp"
            ]
        }
    ]
};
EOF
```

**方案 B：使用临时凭证 API**

Xirsys 提供临时凭证 API，通过服务端接口获取短期有效的 TURN 凭证，避免在客户端代码中硬编码长期凭证。

---

## 常见问题排查

### 视频/音频无法显示

| 现象 | 可能原因 | 解决方案 |
|------|----------|----------|
| 浏览器提示摄像头权限被拒绝 | 非安全上下文 | 确保使用 HTTPS 或 localhost |
| 本地视频正常，远端黑屏 | TURN 服务器未配置或凭证失效 | 检查 `config.js` 中的 TURN 凭证 |
| 双方都无法看到对方 | 防火墙阻止 UDP 连接 | 确保 TURN 服务器 TCP 443 端口可用 |

### Socket.IO 连接失败

| 现象 | 可能原因 | 解决方案 |
|------|----------|----------|
| 页面加载后无反应 | 服务端未启动 | 检查 `node index.js` 是否正常运行 |
| Nginx 代理后 Socket.IO 报错 | 未配置 WebSocket 升级 | 添加 `proxy_set_header Upgrade` 配置 |
| 端口冲突 | 端口被占用 | 更换 PORT 环境变量值 |

### 房间连接异常

| 现象 | 可能原因 | 解决方案 |
|------|----------|----------|
| 提示 "Room is full" | 房间已有 ≥2 个客户端 | 使用新的房间名称 |
| 双方进入房间但无法通话 | 信令交换失败 | 打开浏览器开发者工具查看 Console 日志 |
| 一方退出后另一方无反应 | `bye` 消息未正确传递 | 检查 Socket.IO 连接状态 |

### 检查日志

```bash
# 查看服务端日志
# 服务端通过 console.log 和 log() 函数输出调试信息

# 查看客户端日志
# 打开浏览器开发者工具 → Console 面板
# 客户端会输出所有信令消息和 WebRTC 状态信息
```
