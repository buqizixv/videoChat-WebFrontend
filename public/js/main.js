'use strict';

/**
 * @fileoverview WebRTC 视频聊天应用 - 客户端核心逻辑
 *
 * 本文件包含 WebRTC P2P 视频通话的完整客户端逻辑，包括：
 * 1. Socket.IO 信令连接与事件处理
 * 2. 本地媒体流采集（getUserMedia）
 * 3. RTCPeerConnection 创建与管理
 * 4. SDP Offer/Answer 协商流程
 * 5. ICE 候选地址交换
 * 6. 通话挂断与清理
 *
 * 信令流程概述：
 *   连接 → 创建/加入房间 → 获取媒体 → 交换 SDP → 交换 ICE → P2P 建立
 *
 * @see {@link https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API} WebRTC API
 * @see {@link docs/signaling-protocol.md} 信令协议详细文档
 */

// ─── 全局状态变量 ──────────────────────────────────────────────────

/**
 * 信令通道是否就绪
 * 当对端客户端加入房间后设为 true，表示可以开始 SDP 交换
 * @type {boolean}
 */
var isChannelReady = false;

/**
 * 当前客户端是否为房间 Initiator（发起方）
 * Initiator 负责发起 SDP Offer，非 Initiator 负责回复 Answer
 * @type {boolean}
 */
var isInitiator = false;

/**
 * WebRTC PeerConnection 是否已创建
 * 用于防止重复创建 PeerConnection
 * @type {boolean}
 */
var isStarted = false;

/**
 * 本地音视频媒体流
 * 通过 navigator.mediaDevices.getUserMedia() 获取
 * @type {MediaStream|undefined}
 */
var localStream;

/**
 * RTCPeerConnection 实例
 * WebRTC 对等连接对象，管理与远端的 P2P 连接
 * @type {RTCPeerConnection|null}
 */
var pc;

/**
 * 远端音视频媒体流
 * 通过 RTCPeerConnection 的 onaddstream 事件获取
 * @type {MediaStream|undefined}
 */
var remoteStream;

/**
 * TURN 服务器是否就绪
 * 预留变量，用于异步加载 TURN 配置的场景
 * @type {boolean|undefined}
 */
var turnReady;

// ─── 配置与约束 ────────────────────────────────────────────────────

/**
 * RTCPeerConnection 配置
 * 包含 ICE 服务器（STUN/TURN）地址和凭证
 * 从 config.js 中加载的 turnConfig 对象赋值
 * @type {RTCConfiguration}
 */
var pcConfig = turnConfig;

/**
 * 本地媒体流约束条件
 * 请求同时获取音频和视频轨道
 * @type {MediaStreamConstraints}
 */
var localStreamConstraints = {
    audio: true,
    video: true
  };


// ─── 房间加入逻辑 ──────────────────────────────────────────────────

/**
 * 房间名称
 * 通过浏览器 prompt() 对话框获取用户输入
 * @type {string}
 */
var room = prompt('Enter room name:');

/**
 * Socket.IO 客户端实例
 * 连接到当前页面的服务器地址
 * @type {SocketIOClient.Socket}
 */
var socket = io.connect();

if (room !== '') {
  /**
   * 发送 'create or join' 事件请求加入房间
   * 服务端根据房间内现有客户端数量决定：
   * - 创建新房间（成为 Initiator）
   * - 加入已有房间（成为 Joiner）
   * - 拒绝加入（房间已满）
   */
  socket.emit('create or join', room);
  console.log('Attempted to create or  join room', room);
}

// ─── Socket.IO 信令事件监听 ─────────────────────────────────────────

/**
 * @event created
 * @description 房间创建成功回调
 *
 * 服务端在房间为空时触发，表示当前客户端是房间的第一个参与者（Initiator）。
 * Initiator 将在获取媒体流后发起 SDP Offer。
 *
 * @param {string} room - 房间名称
 */
socket.on('created', function(room) {
  console.log('Created room ' + room);
  isInitiator = true;
});

/**
 * @event full
 * @description 房间已满回调
 *
 * 服务端在房间已有 ≥2 个客户端时触发，当前客户端无法加入。
 *
 * @param {string} room - 房间名称
 */
socket.on('full', function(room) {
  console.log('Room ' + room + ' is full');
});

/**
 * @event join
 * @description 新客户端加入房间通知（Initiator 接收）
 *
 * 当有新客户端请求加入 Initiator 创建的房间时，服务端向 Initiator 发送此事件。
 * Initiator 收到后将 isChannelReady 设为 true，准备发起 SDP 交换。
 *
 * @param {string} room - 房间名称
 */
socket.on('join', function (room){
  console.log('Another peer made a request to join room ' + room);
  console.log('This peer is the initiator of room ' + room + '!');
  isChannelReady = true;
});

/**
 * @event joined
 * @description 成功加入房间回调（Joiner 接收）
 *
 * 当前客户端成功加入已有房间后触发。
 * Joiner 收到后将 isChannelReady 设为 true，准备接收并回复 SDP Offer。
 *
 * @param {string} room - 房间名称
 */
socket.on('joined', function(room) {
  console.log('joined: ' + room);
  isChannelReady = true;
});

/**
 * @event log
 * @description 服务端日志消息
 *
 * 接收服务端通过 log() 辅助函数发送的调试日志，
 * 使用 apply() 将数组展开为 console.log 的参数列表。
 *
 * @param {Array} array - 日志消息数组，首个元素为 'Message from server:'
 */
socket.on('log', function(array) {
  console.log.apply(console, array);
});


// ─── 信令消息处理 ───────────────────────────────────────────────────

/**
 * @event message
 * @description 核心信令消息处理器
 *
 * 处理从对端客户端经服务端转发的所有 WebRTC 信令消息。
 * 根据消息类型执行不同的处理逻辑：
 *
 * | 消息类型 | 条件 | 处理逻辑 |
 * |----------|------|----------|
 * | `"got user media"` | 始终 | 调用 maybeStart() 检查是否可启动连接 |
 * | `{ type: 'offer' }` | 非 Initiator 且未启动 | 创建 PeerConnection → 设置远端描述 → 创建 Answer |
 * | `{ type: 'answer' }` | 已启动 | 设置远端描述，完成 SDP 协商 |
 * | `{ type: 'candidate' }` | 已启动 | 将 ICE 候选地址添加到 PeerConnection |
 * | `"bye"` | 已启动 | 处理远端挂断 |
 *
 * @param {string|Object} message - 信令消息内容
 *   - `string`: 控制消息（"got user media" 或 "bye"）
 *   - `Object`: SDP/ICE 数据对象
 *     - `message.type` (string): 消息类型 - 'offer' | 'answer' | 'candidate'
 *     - `message.sdp` (string): SDP 描述（offer/answer 时）
 *     - `message.label` (number): SDP 媒体描述行索引（candidate 时）
 *     - `message.candidate` (string): ICE 候选地址字符串（candidate 时）
 * @param {string} room - 消息来源房间名
 *
 * @see {@link maybeStart} 启动 WebRTC 连接
 * @see {@link doAnswer} 创建 SDP Answer
 * @see {@link handleRemoteHangup} 处理远端挂断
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



// ─── 信令消息发送 ───────────────────────────────────────────────────

/**
 * 通过 Socket.IO 发送信令消息到指定房间
 *
 * 所有 WebRTC 信令数据（SDP Offer/Answer、ICE Candidate、控制消息）
 * 都通过此函数经服务端转发给对端客户端。
 *
 * @param {string|Object} message - 要发送的信令消息
 *   - `string`: 控制消息，如 "got user media" 或 "bye"
 *   - `Object`: SDP/ICE 数据对象（由 WebRTC API 生成）
 * @param {string} room - 目标房间名称
 *
 * @emits message - 通过 Socket.IO 发送 'message' 事件
 *
 * @example
 * // 发送媒体就绪通知
 * sendMessage('got user media', room);
 *
 * @example
 * // 发送 SDP Offer
 * sendMessage(sessionDescription, room);
 *
 * @example
 * // 发送 ICE Candidate
 * sendMessage({ type: 'candidate', label: 0, id: 'audio', candidate: '...' }, room);
 */
function sendMessage(message, room) {
  console.log('Client sending message: ', message, room);
  socket.emit('message', message, room);
}



// ─── 媒体流采集与显示 ──────────────────────────────────────────────

/**
 * 本地视频 DOM 元素
 * 显示本地摄像头画面（设置 muted 避免回声）
 * @type {HTMLVideoElement}
 */
var localVideo = document.querySelector('#localVideo');

/**
 * 远端视频 DOM 元素
 * 显示对端摄像头画面
 * @type {HTMLVideoElement}
 */
var remoteVideo = document.querySelector('#remoteVideo');

console.log("Going to find Local media");

/**
 * 请求本地媒体流
 * 使用 navigator.mediaDevices.getUserMedia() 获取摄像头和麦克风权限及媒体流。
 * 成功后调用 gotStream() 处理，失败时弹出错误提示。
 *
 * @see {@link gotStream} 媒体流获取成功回调
 */
navigator.mediaDevices.getUserMedia(localStreamConstraints)
.then(gotStream)
.catch(function(e) {
  alert('getUserMedia() error: ' + e.name);
});

/**
 * 本地媒体流获取成功回调
 *
 * 将获取到的媒体流绑定到本地视频元素，并通知对端 "got user media"，
 * 如果对端也已就绪则触发 maybeStart()。
 *
 * @param {MediaStream} stream - 本地音视频媒体流
 *
 * @emits message - 发送 "got user media" 通知对端媒体流已就绪
 *
 * @see {@link maybeStart} 条件满足时启动 WebRTC 连接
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

// ─── WebRTC 连接管理 ────────────────────────────────────────────────

/**
 * 条件启动 WebRTC 连接
 *
 * 检查三个前置条件是否全部满足，满足时创建 RTCPeerConnection 并启动连接：
 * 1. `isStarted === false` — PeerConnection 尚未创建
 * 2. `localStream !== undefined` — 本地媒体流已获取
 * 3. `isChannelReady === true` — 对端已加入房间，信令通道就绪
 *
 * 如果当前客户端是 Initiator，创建连接后立即发起 SDP Offer。
 *
 * @returns {void}
 *
 * @see {@link createPeerConnection} 创建 RTCPeerConnection
 * @see {@link doCall} Initiator 发起 SDP Offer
 *
 * @example
 * // 在收到 "got user media" 消息时调用
 * socket.on('message', function(message) {
 *   if (message === 'got user media') maybeStart();
 * });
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

// ─── 页面关闭处理 ────────────────────────────────────────────────────

/**
 * 页面关闭/刷新时通知对端
 * 通过 message 事件发送 "bye" 字符串，触发对端的 handleRemoteHangup()
 *
 * @listens window#beforeunload
 */
window.onbeforeunload = function() {
  sendMessage('bye', room);
};


// ─── RTCPeerConnection 核心函数 ─────────────────────────────────────

/**
 * 创建 RTCPeerConnection 实例
 *
 * 初始化 WebRTC 对等连接，配置 STUN/TURN 服务器，并绑定以下事件处理器：
 *
 * | 事件 | 处理函数 | 说明 |
 * |------|----------|------|
 * | `onicecandidate` | {@link handleIceCandidate} | 发现新 ICE 候选地址时转发给对端 |
 * | `onaddstream` | {@link handleRemoteStreamAdded} | 远端媒体流到达时绑定到视频元素 |
 * | `onremovestream` | {@link handleRemoteStreamRemoved} | 远端媒体流移除时的清理回调 |
 *
 * 使用 pcConfig 中的 TURN/STUN 服务器配置进行 NAT 穿透。
 * 如果创建失败会弹出 alert 提示用户。
 *
 * @returns {void}
 *
 * @throws {Error} 当浏览器不支持 RTCPeerConnection 时
 *
 * @see {@link pcConfig} ICE 服务器配置
 * @see {@link handleIceCandidate} ICE 候选处理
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

/**
 * 处理本地 ICE 候选地址事件
 *
 * 当 RTCPeerConnection 发现新的 ICE 候选地址时触发。
 * 将候选地址封装为标准消息格式，通过信令服务器转发给对端。
 *
 * 候选地址的字段映射：
 * - `label`: 对应 `event.candidate.sdpMLineIndex`（SDP 媒体描述行索引）
 * - `id`: 对应 `event.candidate.sdpMid`（SDP 媒体描述标识）
 * - `candidate`: 对应 `event.candidate.candidate`（ICE 候选字符串）
 *
 * 当 `event.candidate` 为 null 时表示 ICE 候选收集完毕。
 *
 * @param {RTCPeerConnectionIceEvent} event - ICE 候选事件
 * @param {RTCIceCandidate|null} event.candidate - ICE 候选对象，null 表示收集结束
 *
 * @returns {void}
 *
 * @see {@link sendMessage} 信令消息发送函数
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
 * 处理 createOffer() 失败的错误回调
 *
 * @param {DOMException} event - 创建 Offer 时的错误对象
 * @returns {void}
 */
function handleCreateOfferError(event) {
  console.log('createOffer() error: ', event);
}

/**
 * Initiator 发起 SDP Offer
 *
 * 调用 RTCPeerConnection.createOffer() 创建 SDP Offer，
 * 成功后通过 setLocalAndSendMessage() 设置本地描述并发送给对端。
 *
 * Offer 包含本地媒体能力信息（编解码器、带宽、媒体类型等），
 * 对端收到后将创建对应的 Answer。
 *
 * @returns {void}
 *
 * @see {@link setLocalAndSendMessage} 设置本地描述并发送
 * @see {@link handleCreateOfferError} Offer 创建失败处理
 * @see {@link doAnswer} 对端创建 Answer
 */
function doCall() {
  console.log('Sending offer to peer');
  pc.createOffer(setLocalAndSendMessage, handleCreateOfferError);
}

/**
 * Joiner 创建 SDP Answer
 *
 * 在收到 Initiator 的 Offer 并设置远端描述后，
 * 调用 RTCPeerConnection.createAnswer() 创建 SDP Answer。
 * Answer 包含 Joiner 的媒体能力协商结果。
 *
 * 使用 Promise API 处理异步操作：
 * - 成功：调用 setLocalAndSendMessage() 设置本地描述并发送给 Initiator
 * - 失败：调用 onCreateSessionDescriptionError() 记录错误
 *
 * @returns {void}
 *
 * @see {@link doCall} Initiator 发起 Offer
 * @see {@link setLocalAndSendMessage} 设置本地描述并发送
 * @see {@link onCreateSessionDescriptionError} SDP 创建失败处理
 */
function doAnswer() {
  console.log('Sending answer to peer.');
  pc.createAnswer().then(
    setLocalAndSendMessage,
    onCreateSessionDescriptionError
  );
}

/**
 * 设置本地 SDP 描述并通过信令发送给对端
 *
 * SDP Offer/Answer 创建成功后的统一处理函数：
 * 1. 调用 pc.setLocalDescription() 将 SDP 设置为本地描述
 * 2. 通过 sendMessage() 将 SDP 发送给对端客户端
 *
 * 对端收到后将调用 pc.setRemoteDescription() 设置为远端描述，
 * 从而完成 SDP 协商过程。
 *
 * @param {RTCSessionDescription} sessionDescription - SDP 会话描述对象
 *   - `sessionDescription.type` (string): 'offer' 或 'answer'
 *   - `sessionDescription.sdp` (string): SDP 协议文本
 *
 * @returns {void}
 *
 * @see {@link sendMessage} 信令消息发送
 * @see {@link doCall} 调用方（创建 Offer）
 * @see {@link doAnswer} 调用方（创建 Answer）
 */
function setLocalAndSendMessage(sessionDescription) {
  pc.setLocalDescription(sessionDescription);
  console.log('setLocalAndSendMessage sending message', sessionDescription);
  sendMessage(sessionDescription, room);
}

/**
 * SDP 会话描述创建失败回调
 *
 * @param {Error} error - 错误对象
 * @returns {void}
 */
function onCreateSessionDescriptionError(error) {
  trace('Failed to create session description: ' + error.toString());
}


// ─── 远端媒体流处理 ─────────────────────────────────────────────────

/**
 * 远端媒体流到达回调
 *
 * 当 RTCPeerConnection 接收到远端的音视频流时触发。
 * 将远端流绑定到 remoteVideo 元素进行播放。
 *
 * @param {MediaStreamEvent} event - 媒体流事件
 * @param {MediaStream} event.stream - 远端音视频媒体流
 *
 * @returns {void}
 */
function handleRemoteStreamAdded(event) {
  console.log('Remote stream added.');
  remoteStream = event.stream;
  remoteVideo.srcObject = remoteStream;
}

/**
 * 远端媒体流移除回调
 *
 * 当远端停止发送媒体流时触发。
 *
 * @param {MediaStreamEvent} event - 媒体流事件
 * @returns {void}
 */
function handleRemoteStreamRemoved(event) {
  console.log('Remote stream removed. Event: ', event);
}

// ─── 通话挂断与清理 ─────────────────────────────────────────────────

/**
 * 本地主动挂断通话
 *
 * 执行以下操作：
 * 1. 调用 stop() 关闭本地 PeerConnection
 * 2. 通过信令通知对端 "bye"
 *
 * @returns {void}
 *
 * @see {@link stop} 关闭 PeerConnection
 * @see {@link handleRemoteHangup} 处理远端挂断
 */
function hangup() {
  console.log('Hanging up.');
  stop();
  sendMessage('bye',room);
}

/**
 * 处理远端挂断
 *
 * 当收到对端发送的 "bye" 消息时调用：
 * 1. 调用 stop() 关闭 PeerConnection
 * 2. 重置 isInitiator 为 false
 *
 * @returns {void}
 *
 * @see {@link stop} 关闭 PeerConnection
 * @see {@link hangup} 本地主动挂断
 */
function handleRemoteHangup() {
  console.log('Session terminated.');
  stop();
  isInitiator = false;
}

/**
 * 关闭并清理 RTCPeerConnection
 *
 * 执行以下清理操作：
 * 1. 将 isStarted 标记为 false
 * 2. 关闭 RTCPeerConnection（释放所有连接资源）
 * 3. 将 pc 引用设为 null
 *
 * 调用此函数后，P2P 连接将被完全终止，
 * 如需重新建立连接需再次调用 maybeStart()。
 *
 * @returns {void}
 */
function stop() {
  isStarted = false;
  pc.close();
  pc = null;
}
