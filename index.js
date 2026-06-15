'use strict';

/**
 * @fileoverview WebRTC 视频聊天应用 - 信令服务器
 *
 * 基于 Express + Socket.IO 构建的信令服务器，负责：
 * 1. 提供静态文件服务和页面渲染
 * 2. 管理聊天房间（创建/加入/满员判断）
 * 3. 在客户端之间转发 WebRTC 信令消息（SDP Offer/Answer、ICE Candidate）
 *
 * @requires express
 * @requires socket.io
 * @requires os
 */

// Loading dependencies & initializing express
var os = require('os');
var express = require('express');
var app = express();
var http = require('http');
// For signalling in WebRTC
var socketIO = require('socket.io');

/**
 * Express 静态文件中间件
 * 将 public/ 目录映射为静态资源根目录，提供 CSS、JS 等文件服务
 */
app.use(express.static('public'))

/**
 * @route GET /
 * @description 渲染主页面模板
 * @param {express.Request} req - HTTP 请求对象
 * @param {express.Response} res - HTTP 响应对象
 * @returns {void} 渲染 views/index.ejs 模板并返回 HTML
 */
app.get("/", function(req, res){
	res.render("index.ejs");
});

/**
 * HTTP 服务器实例
 * 将 Express 应用包装为 HTTP 服务器，供 Socket.IO 使用
 */
var server = http.createServer(app);

/**
 * 启动 HTTP 服务器
 * 监听端口由环境变量 PORT 指定，默认为 8000
 * @type {number}
 */
server.listen(process.env.PORT || 8000);

/**
 * Socket.IO 实例
 * 绑定到 HTTP 服务器，提供 WebSocket 信令通道
 * @type {socketIO.Server}
 */
var io = socketIO(server);

/**
 * Socket.IO 连接事件处理器
 * 每当有客户端通过 WebSocket 连接到服务器时触发
 *
 * @listens socketIO.Server#connection
 * @param {socketIO.Socket} socket - 客户端 Socket 实例
 */
io.sockets.on('connection', function(socket) {

	/**
	 * 日志辅助函数
	 * 将服务端日志消息通过 Socket.IO 转发给客户端，用于调试
	 *
	 * 使用 apply() 将 arguments 类数组对象展开为参数列表，
	 * 使所有传入参数都包含在日志数组中。
	 *
	 * @function
	 * @param {...*} arguments - 日志消息参数
	 * @emits log - 向客户端发送 'log' 事件，载荷为消息数组
	 */
	function log() {
	  var array = ['Message from server:'];
	  array.push.apply(array, arguments);
	  socket.emit('log', array);
	}


    // ─── Socket.IO 信令事件定义 ───────────────────────────────────

    /**
     * @event message
     * @description 客户端信令消息转发
     *
     * 接收客户端发送的 WebRTC 信令消息，并将其广播到指定房间内的其他客户端。
     * 消息内容可以是字符串（如 "got user media"、"bye"）或对象（SDP Offer/Answer、ICE Candidate）。
     *
     * @param {string|Object} message - 信令消息内容
     *   - string: 控制消息，如 "got user media" 或 "bye"
     *   - Object: WebRTC 协议数据，如 { type: 'offer', sdp: '...' }
     * @param {string} room - 目标房间名称
     *
     * @emits message - 向房间内其他客户端转发原始消息和房间名
     *
     * @example
     * // 客户端发送 Offer
     * socket.emit('message', { type: 'offer', sdp: 'v=0\r\n...' }, 'my-room');
     *
     * @example
     * // 客户端发送 ICE Candidate
     * socket.emit('message', { type: 'candidate', label: 0, id: 'audio', candidate: '...' }, 'my-room');
     */
    socket.on('message', function(message, room) {
	  log('Client said: ', message);
	  // for a real app, would be room-only (not broadcast)
	  socket.in(room).emit('message', message, room);
	});

	/**
	 * @event create or join
	 * @description 创建或加入聊天房间
	 *
	 * 核心信令事件，处理客户端的房间创建/加入请求。
	 * 根据房间内现有客户端数量执行不同逻辑：
	 *
	 * - **0 个客户端**：当前客户端创建房间，成为 Initiator（发起方）
	 *   - 向发起者发送 'created' 事件
	 *
	 * - **1 个客户端**：当前客户端加入房间，触发双方信令交换准备
	 *   - 向房间广播 'join' 事件（通知 Initiator 有对端加入）
	 *   - 向加入者发送 'joined' 事件
	 *   - 向房间广播 'ready' 事件（双方就绪）
	 *
	 * - **≥2 个客户端**：房间已满，拒绝加入
	 *   - 向请求者发送 'full' 事件
	 *
	 * @param {string} room - 房间名称（由用户输入）
	 *
	 * @emits created - 房间创建成功（仅发送者），载荷：room, socket.id
	 * @emits join - 有新客户端加入（房间内所有人），载荷：room
	 * @emits joined - 成功加入房间（仅发送者），载荷：room, socket.id
	 * @emits ready - 双方就绪（房间内所有人），无载荷
	 * @emits full - 房间已满（仅发送者），载荷：room
	 *
	 * @example
	 * // 客户端请求加入房间
	 * socket.emit('create or join', 'my-room');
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
	 * @event ipaddr
	 * @description 查询服务器 IPv4 地址
	 *
	 * 遍历服务器所有网络接口，返回非回环（non-loopback）的 IPv4 地址。
	 * 主要用于客户端获取服务器的局域网 IP，便于调试或直连场景。
	 *
	 * @emits ipaddr - 向请求者返回 IPv4 地址字符串
	 *
	 * @example
	 * // 客户端请求服务器 IP
	 * socket.emit('ipaddr');
	 * socket.on('ipaddr', function(address) {
	 *   console.log('Server IP:', address);
	 * });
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
	 * @event bye
	 * @description 客户端离开通知
	 *
	 * 接收客户端主动发送的离开通知。
	 * 当前实现仅记录日志，不执行房间清理操作。
	 *
	 * 注意：此事件与通过 message 事件发送的 'bye' 字符串不同：
	 * - Socket 事件 'bye'：通知服务端客户端即将断开
	 * - 消息体 'bye'：通过 message 事件转发给对端客户端，触发 handleRemoteHangup()
	 *
	 * @example
	 * // 客户端通知服务端即将离开
	 * socket.emit('bye');
	 */
	socket.on('bye', function(){
	  console.log('received bye');
	});

  });
