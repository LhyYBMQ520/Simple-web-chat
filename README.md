# Simple-web-chat

这是一款基于 Node.js、WebSocket 和 WebRTC 的轻量级网页即时聊天应用，支持实时消息、会话管理、消息历史、文件传输及音视频通话。

## 📋 项目介绍

用户无需注册即可获得唯一的临时 ID，通过交换 ID 建立会话并实时对话。首次打开网页时也可以选择免注册永久账号：浏览器生成密钥对，服务端保存公钥，客户端使用私钥完成 challenge-response 登录；永久账号的会话列表和联系人备注会持久化到服务端，清除浏览器数据或更换设备后，只要导入凭据即可恢复原有会话。消息按身份类型分类存入服务端 SQLite 数据库，游客数据遵循 24 小时生命周期，永久账号数据不会因游客 UID 清理而删除。

## ✨ 主要特性

- **⚡ 实时通信**：基于 WebSocket 的双向实时消息传输
- **🆔 临时身份**：自动生成唯一用户 ID，有效期为 24 小时，到期后自动换新并清理关联会话数据
- **🔐 免注册永久账号**：无需邮箱或密码，使用浏览器生成的 ECDSA P-256 密钥对完成身份认证；私钥保存在浏览器，可导出凭据用于清除网站数据或更换设备后的恢复；新建账号后会在“我”页面提醒备份凭据
- **💾 消息存储**：使用 SQLite 数据库持久化聊天记录
- **📋 会话管理**：统一使用聊天工作区管理会话；桌面端显示左侧窄栏，移动端显示底部导航；游客模式提供“会话”和“我”，永久账号额外提供“联系人”；永久账号的会话列表和备注会同步到服务端，凭据恢复后自动还原
- **永久账号好友**：支持离线好友申请、上线自动接收和跨设备恢复。移除会话后仍可从联系人重新打开聊天。
- **🏷️ 永久账号昵称**：永久账号可设置、修改和清空昵称。“我”页面可切换本机聊天界面使用昵称或 ID。联系人列表与顶部名片固定优先显示昵称，无昵称时显示 ID。自己的真实 ID 始终可在“我”页面复制。
- **👥 在线状态**：实时显示联系人在线/离线状态
- **📝 用户备注**：为联系人设置备注名称，便于识别；永久账号备注跨设备同步
- **🔔 未读提醒**：未读消息提示，及时获取新消息通知
- **✏️ 消息编辑与撤回**：点击编辑按钮一键回填至输入框，修改后发送即可更新消息；或撤回为系统提示态
- **⌨️ 多行输入框**：支持桌面 Enter 发送、移动端 Enter 换行，Ctrl/Shift/Cmd+Enter 手动换行；粘贴文本保留原始换行，输入框自动增高至 3 行后滚动
- **😊 表情选择器**：输入框旁表情按钮，弹出面板支持分类浏览和关键词搜索，点击表情插入光标位置
- **💬 引用回复**：点击消息旁的引用按钮，输入栏上方显示被引用消息预览，发送后可点击引用跳转到原消息并高亮
- **✅ 消息已读状态**：每条消息在时间小字旁显示已读/未读状态，阅读状态可实时同步
- **🖼️ 图片与文件传输**：配置 Cloudflare R2 后可发送图片（支持灯箱预览）和文件，文件流由浏览器直传/直下，不经过应用服务器
- **📶 连接状态与延迟**：会话列表标题右侧实时显示与服务器连接状态及网络延迟
- **📱 响应式设计**：桌面端使用左侧导航窄栏和会话侧栏，移动端使用底部导航，并针对窄屏调整会话切换、聊天返回和输入交互
- **📞 音视频通话**：基于 WebRTC 的实时语音、视频和屏幕共享（浏览器支持时可共享系统音频）；Android 浏览器优先使用本机 Screensharing App（独立仓库：[Simple-web-chat-android](https://github.com/LhyYBMQ520/Simple-web-chat-android)）的 WebRTC 屏幕源，系统音频经 PCM WebSocket 和 AudioWorklet 接入，网页继续采集麦克风；原生源不可用时回退浏览器屏幕采集，屏幕源停止时保留通话并降级为语音；支持静音、摄像头开关、前后摄像头切换、可用音频输出选择、连接模式显示、强制 TURN 中继、RTT 延迟及网络切换后的 ICE restart
- **⚙️ 核心功能零配置**：不配置 R2 或 TURN 也能使用文字聊天；文件传输和复杂网络下的通话中继需另行配置
- **🛡️ 管理员面板**：配置 `ADMIN_SECRET` 后访问 `/admin`，支持账号查询/改昵称/禁用/启用/删除、会话库查看与删除、游客 UID 强制过期、在线监控与操作日志，与主聊天界面完全分离

## 🛠️ 技术栈

- **前端**：HTML5、CSS3、原生 JavaScript 模块、WebSocket、WebRTC
- **后端**：Node.js、TypeScript、Express、WebSocket (ws)
- **运行时**：tsx（TypeScript 直接运行，无需预编译，生产环境还是建议先 build 再 start ）
- **数据库**：SQLite3 (better-sqlite3)
- **UI 图标库**：FontAwesome 7.2.0（已本地化）
- **字体**：Google Fonts（Noto Sans SC / JP / KR + Noto Color Emoji）

## 📦 依赖项

```json
{
  "dependencies": {
    "@aws-sdk/client-s3": "^3.1045.0",
    "@aws-sdk/s3-request-presigner": "^3.1045.0",
    "better-sqlite3": "^12.8.0",
    "dotenv": "^17.4.2",
    "express": "^5.2.1",
    "ws": "^8.20.0"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.13",
    "@types/express": "^5.0.6",
    "@types/node": "^25.6.0",
    "@types/ws": "^8.18.1",
    "tsx": "^4.21.0",
    "typescript": "^6.0.3"
  }
}
```

## 🚀 快速开始

### 前置要求

- **Node.js** 20+（推荐当前 LTS 版本 24；`better-sqlite3 12.x` 不支持 Node.js 18）
- **pnpm**（推荐）包管理器

> 安装 Node.js：[官网下载](https://nodejs.org/) 或使用 [nvm-windows](https://github.com/coreybutler/nvm-windows)（Windows）/ [nvm](https://github.com/nvm-sh/nvm)（macOS/Linux）
>
> 安装 pnpm：`npm install -g pnpm`

### 安装步骤

#### 1. 克隆项目

```bash
git clone https://github.com/LhyYBMQ520/Simple-web-chat.git
cd Simple-web-chat
```

#### 2. 安装依赖

```bash
pnpm install
```

#### 3. 配置文件传输（可选，需要文件/图片功能时配置）

项目当前以 Cloudflare R2 作为对象存储。底层使用 S3 API，但其他 S3 兼容服务的端点、公开 URL 和路径风格可能需要额外适配。复制并编辑配置文件：

```bash
cp .env.example .env
```

编辑 `.env` 填入你的 R2 凭据：

```env
STORAGE_PROVIDER=r2
STORAGE_ENDPOINT=https://<your-account-id>.r2.cloudflarestorage.com
STORAGE_BUCKET=chat-files
STORAGE_ACCESS_KEY=<your-access-key>
STORAGE_SECRET_KEY=<your-secret-key>
STORAGE_REGION=auto
MAX_FILE_SIZE=10485760
UPLOAD_URL_EXPIRY=300
FILE_RETENTION_DAYS=14
```

> **获取 R2 凭据**：Cloudflare 控制台 → R2 → 创建存储桶 → 管理 API 令牌。Access Key 和 Secret Key 在 API 令牌页面获取。

配置完成后，还需在 R2 控制台处理以下两项：

#### 3.1 配置 CORS 策略

存储桶 → Settings → CORS Policy → Add CORS Policy → 切换到 **JSON** 标签页，粘贴：

```json
[
  {
    "AllowedOrigins": ["http://localhost:21451"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["Content-Type", "Content-Disposition"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

> R2 CORS 策略必须使用 JSON 格式。建议让 `AllowedOrigins` 精确匹配实际来源（仅包含 `scheme://host[:port]`，不要带路径或末尾 `/`）：本地开发填 `http://localhost:21451`，部署后改为你的 HTTPS 域名。浏览器使用预签名 URL 直传时，CORS 是必需的。

若不配置对象存储，纯文本聊天功能不受影响。

#### 4. 配置 WebRTC TURN 中继（可选）

TURN 与 R2 相互独立。未配置 TURN 时，通话仍会使用 Google 公共 STUN 尝试局域网或 P2P 直连，但在严格 NAT、防火墙或部分移动网络下可能无法建立媒体连接。

在 `.env` 中添加：

```env
TURN_SERVER_URLS=turn:your-coturn-server.com:3478?transport=udp;turn:your-coturn-server.com:3478?transport=tcp
TURN_USERNAME=your-username
TURN_CREDENTIAL=your-password
```

`TURN_SERVER_URLS` 支持使用分号、逗号或空格分隔多个 `turn:` / `turns:` 地址，建议同时配置 UDP 和 TCP 地址。配置完成后重启服务并刷新网页，通话菜单中的“中继”开关才会可用。

#### 5. 配置管理员面板（可选）

在 `.env` 中设置管理员密钥后，访问 `http://localhost:21451/admin` 可打开管理后台：

```env
ADMIN_SECRET=please-change-me
```

- 请使用足够强度的随机串（如 `openssl rand -hex 32`），不要外泄
- 未设置 `ADMIN_SECRET` 时 `/api/admin/*` 全部返回 503，不影响主聊天功能
- 管理员令牌仅保存在服务端内存，有效期 2 小时，服务重启后需重新登录
- 管理后台可查看聊天明文，请勿向不可信人员泄露密钥

---

### 开发模式

`tsx` 直接运行 TypeScript 源码，无需预编译，修改代码后重启即可生效：

```bash
pnpm dev
```

服务将运行在 `http://localhost:21451`。端口目前固定为 `21451`。

---

### 生产模式（部署用）

先编译 TypeScript 为 JavaScript，再用 Node.js 运行编译产物：

```bash
pnpm build          # 编译 TypeScript → JavaScript，输出到 dist/
pnpm start          # 运行编译后的 dist/server.js
```

或一步完成：

```bash
pnpm build && pnpm start
```

生产部署应在应用前配置 HTTPS 反向代理，并正确转发 WebSocket Upgrade。除 `localhost` 外，摄像头、麦克风和屏幕共享等浏览器媒体 API 通常只允许在安全上下文（HTTPS）中使用；页面使用 HTTPS 后，WebSocket 会自动连接为 WSS。

---

### 其他命令

```bash
pnpm typecheck      # 仅检查 TypeScript 类型，不产出文件
```

### 打开浏览器

本机访问 `http://localhost:21451`。局域网可用 `http://IP:21451` 测试文字聊天；音视频及屏幕共享应通过 HTTPS 域名访问。

> **💡 提示**：如果你没有安装 pnpm，也可以使用 npm：
>
> ```bash
> npm install
> npm run dev
> ```

## 💬 使用指南

### 快速开始聊天

1. **获取您的 ID**
   - 打开导航中的“我”，在侧栏底部查看和复制真实 ID。永久账号也可以在这里导入或导出凭据
   - 游客 ID 由时间戳和随机数组成，永久账号 ID 由服务端分配
   - 永久账号可点击顶部名片旁的笔形按钮修改昵称。清空输入框并确认即可清除昵称
   - 在侧栏底部点击“显示 ID”或“显示昵称”，切换本浏览器中的聊天名称显示方式。自己的顶部名片和联系人列表始终优先显示昵称

2. **添加聊天对象**
   - 游客：双方在线时，在“会话”右上角点击“+”，输入对方游客 ID 并发送请求，由对方在弹窗中确认。游客请求不离线保存。
   - 永久账号：在“会话”或“联系人”右上角点击“+”，输入对方永久账号 ID。服务端保存后提示申请已发送，对方可以离线。
   - 在“联系人 → 收到的请求”同意或忽略好友申请。在线时即时收到，刷新、重连或换设备登录会恢复未处理的申请。重复发送不会叠加；双方互相申请时，后申请的一方需处理收到的请求。忽略后对方可重新申请。

3. **开始聊天**
   - 永久账号同意申请后，服务端同时建立好友关系和双方会话。发起方若已离线，下次登录即可看到好友和会话。
   - 在右侧聊天窗口输入消息；桌面端按 Enter 发送，移动端 Enter 仅换行；Ctrl/Shift/Cmd+Enter 手动换行；空内容时发送按钮禁用
   - 游客消息会在临时 ID 生命周期内自动保存到服务端数据库，永久账号消息按账号会话长期保存

4. **管理会话**
   - 点击“会话”页面中的会话可切换聊天对象
   - 桌面端再次点击当前会话可关闭聊天窗口，移动端使用聊天页左上角返回按钮
   - 点击会话右侧的操作按钮，或在桌面端右键点击会话，可显示管理菜单
   - 支持添加会话备注或从列表移除会话。永久账号在连接和账号绑定成功后可以操作，改动会同步到服务端
   - 移除会话保留服务端消息历史。永久账号仍保留好友和备注，可点击联系人重新打开，新消息也会恢复会话。游客历史仍按游客 ID 的有效期清理。
   - **删除好友**：在“联系人”中点击好友右侧的删除好友图标并确认。此操作不可撤销，会删除双方的好友关系、会话、备注、聊天记录及附件。重新添加好友后从空白聊天开始。

### 功能说明

- **在线状态指示**：会话行显示“在线”或“离线”，在线头像带绿色圆点
- **聊天工作区**：桌面端左侧窄栏提供“会话”和“我”，永久账号额外显示“联系人”；移动端将导航放在底部，进入聊天后自动隐藏导航
- **调整侧栏宽度**：桌面端拖动侧栏右缘可调整宽度，默认 300 px，范围为 240–480 px。窗口较窄时，上限会自动降低，为聊天区域留出空间。“会话”“联系人”和“我”共用该宽度。
- **未读消息计数**：有未读消息时会在会话导航和对应会话行显示未读数量
- **最近会话**：会话按最近活动排序。游客刷新页面后可恢复活动时间和顺序，永久账号使用服务端同步的时间
- **消息历史**：切换会话时从服务端加载双方的历史消息。游客会话受游客 ID 有效期限制
- **消息编辑/撤回**：点击消息旁的编辑按钮，原文即刻回填到输入框，修改后按 Enter 或点击发送直接更新消息；撤回后显示为“你撤回了一条消息/对方撤回了一条消息”
- **引用回复**：点击消息旁的引用按钮，输入栏上方出现蓝色引用预览条，显示被引用消息的发送者和内容摘要；发送后消息气泡内展示引用预览，点击可跳转到原消息并高亮所在行
- **输入框交互**：桌面端 Enter 发送、移动端 Enter 换行；Ctrl/Shift/Cmd+Enter 手动换行；粘贴保留完整换行格式；输入框自动增高至 3 行后出现滚动条；空内容时发送按钮禁用并提示“不能发送空消息”；Esc 依次取消引用状态和编辑回填；输入框左侧表情按钮点击弹出表情选择器
- **消息状态小字**：普通消息显示“时间 · 已读/未读”，已编辑消息显示“编辑时间 · 已编辑 · 已读/未读”
- **撤回消息显示规则**：已撤回消息会清除时间与已读/未读状态显示
- **连接状态显示**：在工作区侧栏标题右侧显示连接中/重连中/已断开/已连接等状态图标
- **同一身份多处打开**：每个永久账号或游客 ID 同时只保留一个在线页面。新页面成功绑定后，旧页面会显示“当前页面已下线”，停止自动重连。如需切回，点击“在此页面重新连接”。普通网络中断仍会自动重连。
- **连接延迟显示**：已连接时显示与服务器的实时延迟（ms）
- **游客 ID 有效期**：游客 ID 有效期为 24 小时，过期后页面会自动生成新 ID
- **永久账号凭据备份提醒**：首次创建永久账号（点击“创建新账号”）后会自动打开“我”页面，在导出凭据按钮下方提示备份。点击“知道了”、成功导出凭据或切换账号模式后，提示会关闭。清除浏览器网站数据或更换设备后，可以用导出的凭据恢复账号和会话
- **通话功能**：会话标题栏右侧的通话下拉菜单可选择语音通话、视频通话或屏幕共享，并设置自动/省流/标准/高清质量档位及麦克风回声消除、降噪、自动增益（部分移动浏览器不支持主动共享屏幕，不支持时会显示明确提示）；Android 浏览器发起屏幕共享时会优先连接本机 Screensharing App 的 WebRTC 视频和系统音频源，网页继续采集麦克风；原生源不可用时回退浏览器屏幕采集；除屏幕源停止后自动降级为语音外，通话模式不能在通话中主动切换；通话浮层显示通话对象的昵称或 ID，有备注时一并显示。语音通话可最小化为按文本长度自适应的状态胶囊，视频和屏幕共享可最小化为跟随主画面比例的悬浮窗，三种最小化窗口均支持鼠标和触摸拖动。拖动过的窗口会在窗口尺寸或视口变化时重新调整位置。视频和屏幕共享还可通过 Fullscreen API 进入浏览器真全屏，并在支持 Picture-in-Picture API 的浏览器中将主画面切换为浏览器外原生画中画窗口；连接信息区显示 ICE 模式、RTT、实际发送或接收码率、分辨率、帧率、丢包和抖动；屏幕源停止时通话保留并降级为纯语音；网络切换时自动重新协商，无需挂断重拨
- **强制中继**：TURN 配置有效时，会话标题栏的“中继”开关可让本端发起的新通话仅使用 TURN；开关只影响发起方，不影响本端接听的来电，且通话中会锁定以避免误以为当前连接策略可即时切换

### Android 本机屏幕共享

- Android 浏览器仅在 User-Agent 判定为 Android 时探测 `http://127.0.0.1:18765/status`，桌面浏览器不会访问本机 Screensharing App 接口
- 使用前需在 Screensharing App 中完成屏幕共享授权；App 的录音权限只用于系统播放音频采集，不采集麦克风，网页麦克风仍由浏览器单独授权和采集
- App 未启动或未就绪时，网页会尝试回退浏览器原生屏幕共享；Android 浏览器也不支持时，错误提示会引导用户打开 Screensharing App
- 拒绝 App 录音权限不会影响屏幕和网页麦克风，网页会提示系统音频不可用
- App 停止或屏幕权限撤销后，网页只移除 Android 视频和系统音频轨道，保留网页麦克风，并通过 `callMediaState` 和 SDP 重协商让双方同步降级为语音
- App 负责在横竖屏切换时更新 VirtualDisplay 和采集 Surface；网页根据收到的视频尺寸重新计算普通、悬浮和全屏画面比例
- Android 若提示权限请求被其他应用的气泡或叠加层阻止，需要先关闭聊天气泡、翻译悬浮按钮、录屏浮窗或系统侧边栏后重试

### 强制 TURN 中继

- 先在 `.env` 中完整配置 `TURN_SERVER_URLS`、`TURN_USERNAME` 和 `TURN_CREDENTIAL`，然后重启服务并刷新页面
- 发起方打开会话标题栏的“中继”开关后再发起语音、视频或屏幕共享，当前 `RTCPeerConnection` 使用 `iceTransportPolicy: relay`
- 接听方无需打开开关；连接建立后，两端都应显示“UDP 中继”或“TCP 中继”，而不是 LAN/P2P
- 开关偏好保存在浏览器本地，仅对开启开关的一端随后发起的新通话生效；已有通话和本端接听的来电仍使用自动策略
- 未配置 TURN 时开关不可用；TURN 配置存在但服务器不可达或凭据错误时，强制中继通话将无法建立，不会自动回退到直连

### 通话质量与麦克风处理

通话质量默认为“自动”；菜单中的质量设置会保存到浏览器，并应用于本端随后建立的新通话：

| 档位 | 摄像头目标 | 屏幕共享目标 | 摄像头码率 | 屏幕码率 | 麦克风单声道 | 系统音频立体声 |
| ------ | ------------ | -------------- | -------------- | ------------ | ---------------- | ------------------ |
| 自动 | 1280×720 / 30fps | 1920×1080 / 30fps | 浏览器自动 | 浏览器自动 | 浏览器自动 | 浏览器自动 |
| 省流 | 854×480 / 15fps | 1280×720 / 15fps | 500kbps | 700kbps | 24kbps | 64kbps |
| 标准 | 1280×720 / 30fps | 1920×1080 / 30fps | 2Mbps | 3Mbps | 48kbps | 128kbps |
| 高清 | 1920×1080 / 30fps | 1920×1080 / 60fps | 6Mbps | 10Mbps | 96kbps | 192kbps |

- 麦克风统一请求 48kHz / 16bit / 单声道，使用 `speech` 语音内容提示，默认开启回声消除、降噪和自动增益；三项处理仍可在通话菜单中分别关闭
- 浏览器原生屏幕共享的系统音频请求 48kHz / 16bit / 双声道，使用 `music` 内容提示并关闭回声消除、降噪和自动增益；Android 本机源通过 WebSocket 传输 48kHz / 16bit / 双声道 PCM，再由网页 AudioWorklet 转换为系统音频轨道
- 浏览器原生屏幕共享在浏览器声明支持时请求 `restrictOwnAudio`，并通过 `selfBrowserSurface: 'exclude'` 排除当前聊天标签页；这些是浏览器提示，不保证过滤整个系统混音中的远端通话声音，共享系统音频时仍建议使用耳机
- Android PCM 播放使用约 80ms 预缓冲、欠载后重新缓冲和短淡入淡出，控制台每 5 秒记录缓冲时长、underrun 和 overflow；系统音频不可用时提示用户，但屏幕和网页麦克风仍可继续使用
- 仅系统音频对应的 Opus 媒体段协商 `stereo=1;sprop-stereo=1`；麦克风媒体段主动移除立体声参数
- WebRTC 仍会在弱网、编码器过载或浏览器限制时自动降低实际码率与帧率
- 屏幕共享使用 `maintain-framerate` 帧数优先降级策略，网络或编码压力较大时优先降低分辨率/画面质量；摄像头仍使用 `balanced`
- 采集约束是目标值，浏览器可能根据设备能力选择较低分辨率或帧率
- 通话浮层优先显示本端实际发送质量；屏幕共享观看端没有本地视频轨时显示实际接收质量；控制台同时记录浏览器最终采用的媒体参数
- 屏幕内容变化少时，浏览器会主动减少编码帧，这是正常的编码行为
- 前后摄像头切换需浏览器枚举到至少两个视频输入；听筒/免提上拉菜单受浏览器的 `setSinkId()` 和设备枚举能力限制，不支持时需使用系统音频设置
- 浏览器原生画中画仅用于视频和屏幕共享：观看方使用远端主画面，共享发起方使用本地共享画面；按钮会在视频尚未就绪或浏览器不支持 `requestPictureInPicture()` 时禁用，结束通话会自动退出画中画

### 通话中网络切换

- Wi-Fi 与移动网络互相切换时，原 ICE 候选对会失效，界面短暂显示“重连中…”属于正常现象
- 手机锁屏或切后台后，浏览器可能暂停或回收 WebSocket；页面通过 `visibilitychange`、`pageshow`、窗口焦点和网络恢复事件主动检查连接，使用指数退避重连并避免重复创建 socket
- WebSocket 重新连接并完成 UID 绑定后，会同步当前会话状态并重新加载历史消息以补齐后台期间错过的内容；通话中还会自动执行完整 ICE restart，现有音视频或屏幕共享 track 不会重新采集
- 恢复后连接标签会重新读取实际候选对：私网显示“LAN 直连”，同 `/64` 全局 IPv6 显示“IPv6 LAN”，跨 IPv6 前缀显示“IPv6 P2P”，其他公网直连显示“P2P 直连”，使用 TURN 时显示 UDP/TCP 中继
- 如果运营商 NAT 无法建立 P2P 且服务端未配置 TURN，切换到移动网络后可能无法恢复；此时需要配置 TURN 作为兜底

## 📁 项目结构

```text
Simple-web-chat/
├── server.ts                       # Express + WebSocket 入口及 HTTP API
├── .env.example                    # R2、上传限制、TURN 和管理员配置模板
├── package.json                    # 依赖与运行脚本
├── pnpm-lock.yaml                  # pnpm 锁文件
├── package-lock.json               # npm 锁文件
├── tsconfig.json                   # TypeScript 编译配置
├── README.md                       # 项目说明
├── LICENSE                         # MIT 许可证
├── db/                             # 分类数据库目录（运行时生成）
│   ├── attachments/                # 独立的附件登记与删除重试库
│   ├── guest-chats/                # 游客与游客之间的聊天数据库
│   ├── account-chats/              # 永久账号之间的聊天数据库
│   ├── accounts/                   # 永久账号公钥与账号资料
│   ├── sessions/                   # 永久账号登录会话
│   └── admin/                      # 管理员操作日志
├── src/                            # 服务端 TypeScript 模块
│   ├── config/
│   │   ├── constants.ts            # 路径、存储、TURN 和管理员等配置
│   │   └── webrtc-config.ts        # STUN/TURN ICE 服务器配置
│   ├── services/
│   │   ├── account-service.ts      # 永久账号、公钥认证与登录会话
│   │   ├── session-db-service.ts   # 会话数据库与消息持久化
│   │   ├── uid-service.ts          # UID 生命周期
│   │   ├── admin-service.ts        # 管理员认证、操作日志与管理功能
│   │   └── storage-service.ts      # R2/S3 预签名 URL
│   └── ws/
│       ├── connection-handler.ts   # WebSocket 消息路由
│       └── signaling-handler.ts    # WebRTC 信令转发
└── public/                         # 前端静态资源
    ├── index.html                  # SPA 页面
    ├── admin.html                  # 管理后台页面（与主界面分离）
    ├── css/
    │   ├── style.css               # 通用控件、消息、输入区和通话样式
    │   ├── chat-workspace.css      # 导航、会话、资料页、会话菜单和布局样式
    │   └── admin.css               # 管理后台样式
    ├── js/
    │   ├── app-state.js             # 前端状态
    │   ├── account-module.js         # 永久账号密钥、认证、凭据导入导出与昵称管理
    │   ├── admin.js                 # 管理后台逻辑
    │   ├── android-screen-source-module.js # Android 本机 WebRTC 屏幕源
    │   ├── android-pcm-worklet.js   # Android 系统音频 PCM AudioWorklet
    │   ├── uid-module.js            # UID 生成与展示
    │   ├── message-module.js        # 消息渲染
    │   ├── session-module.js        # 聊天标题、通话入口与会话操作
    │   ├── chat-workspace-module.js # 会话、联系人、个人资料和请求工作区
    │   ├── ws-module.js             # WebSocket 通信与心跳
    │   ├── file-upload-module.js    # 文件预签名直传
    │   ├── webrtc-module.js         # WebRTC 核心
    │   ├── webrtc-ui-module.js      # WebRTC 通话 UI
    │   ├── emoji-data.js            # 表情数据
    │   ├── emoji-module.js          # 表情选择器
    │   ├── test-version-notice-module.js # 测试版本提示弹窗
    │   └── script.js                # 入口与模块装配
    └── fontawesome-free-7.3.1-web/ # 本地图标库
```

## 🔧 核心功能说明

### 后端实现

- **模块化架构**：`server.ts` 仅负责启动与装配，核心逻辑拆分到 `src/config`、`src/services`、`src/ws`，全部使用 TypeScript 编写，具备完整的类型定义
- **WebSocket 连接管理**：维护活跃的客户端连接映射
- **用户绑定**：接收并绑定用户 ID 和 WebSocket 连接
- **消息路由**：实现两个用户间的消息转发
- **在线列表广播**：实时推送在线用户列表
- **数据持久化**：游客消息按 24 小时生命周期存储到 `db/guest-chats`；永久账号消息存储到 `db/account-chats`，不会被游客 UID 清理任务删除
- **消息编辑/撤回**：提供 `editMessage` 与 `recallMessage` 协议，服务端校验消息归属与会话关系后更新数据库并双向广播变更
- **消息已读同步**：通过 `read_at` 字段标记已读状态；当用户进入会话或正在查看该会话时，自动更新并推送已读状态
- **心跳响应机制**：处理前端 `ping` 心跳并回传 `pong`，用于客户端连接质量与延迟测量
- **UID 生命周期管理**：记录 UID 创建时间，自动计算 24 小时过期时间，前后端统一校验 UID 有效性；过期时自动删除关联的会话 DB 文件
- **会话数据库独立存储**：每对用户拥有独立数据库文件，按身份类型分类存放在 `db/guest-chats` 或 `db/account-chats`，文件按排序后的 ID 命名以避免重复；旧版本根目录数据库会在启动时迁移到游客目录
- **永久账号认证**：通过 ECDSA P-256 challenge-response 验证公钥，服务端仅保存公钥和会话令牌哈希；挑战有效期 2 分钟，登录会话有效期 30 天
- **认证安全增强**：`challenge` 请求绑定客户端 IP 摘要，`verify` 时校验 IP 一致性；对 challenge/verify 接口按 IP 限流；verify 失败累计达到阈值后按 IP 和公钥锁定一段时间；完善 challengeId、签名等字段长度校验
- **禁用账号即时失效**：账号被禁用后，已存在的登录 session 在下次校验时立即失效并被清理
- **好友与会话同步**：首次升级时，服务端在 `accounts.db` 中将双方都已保存的永久会话转为好友。旧单边会话只允许查看历史，可从聊天页重新申请。成为好友前不能引用、编辑、撤回、上传附件或发起通话。仅有聊天库文件不会自动建立好友。绑定成功后通过 `bindResult` 恢复会话、好友和收到的申请。
- **永久账号昵称同步**：`accounts` 表的 `display_name` 字段保存永久账号昵称；`POST /api/account/profile` 修改昵称后，服务端通过 WebSocket `profile` 消息广播给所有在线永久账号客户端，绑定成功时也会下发本人与已在线永久账号的资料
- **对象存储服务**：以 Cloudflare R2 为默认实现，提供预签名上传 URL、带 `response-content-disposition` 的预签名下载 URL（307 重定向，不经过应用服务器传输文件流），并在撤回文件消息时请求删除对象
- **文件上传校验**：前后端双重校验文件大小，限制值由 `MAX_FILE_SIZE` 环境变量统一控制，通过 `/js/config.js` 动态注入前端
- **动态前端配置**：`/js/config.js` 由服务端动态生成并禁用缓存，向浏览器注入 `MAX_FILE_SIZE`、WebRTC ICE 服务器及 TURN 可用状态
- **WebRTC 信令转发**：支持通话请求、接受、拒绝、挂断、媒体状态、ICE 重启、SDP 和 ICE 候选等信令，服务端纯转发 + 详细日志（媒体降级、ICE 重启请求、ICE 候选类型/协议、SDP 协商阶段）
- **管理员服务**：独立的 `admin-service.ts` 处理管理后台业务；管理员密钥与普通永久账号完全隔离，使用 `crypto.timingSafeEqual` 比对；登录限流 + 失败锁定；管理令牌仅存内存，有效期 2 小时，重启即失效；敏感操作（登录失败、账号增删改、禁用/启用、撤销凭证、删除消息/会话库、强制过期 UID、查看聊天明文）写入 `db/admin/admin-logs.db` 操作日志；管理员删除账号会连带清理其会话数据库和关联 R2 文件；管理员查看/删除消息和删除整个会话数据库时，服务端会通过 `messageDeleted` / `chatDeleted` 消息通知双方在线客户端即时刷新界面；管理后台通过 `adminBind` WebSocket 通道接收 `adminRefresh` 推送（账号创建/变更、消息增删、游客 UID 变化、在线连接变化、操作日志追加），各页签实时刷新，另以 30 秒轮询兜底

### 前端实现

- **模块化架构**：`script.js` 负责入口装配，核心逻辑拆分至状态、UID、消息、会话、WebSocket、文件、表情、Android 本机媒体源和 WebRTC 模块
- **UI 交互**：首页 HTML 和 CSS 直接呈现聊天工作区，身份初始化完成后开放操作。桌面端使用左侧窄栏，移动端使用底部导航。聊天窗口支持消息输入、附件草稿、引用和回到底部
- **WebSocket 通信**：与服务器建立持久连接
- **本地存储**：使用 localStorage 保存会话、备注、游客会话的最近活动时间、身份模式、账号 ID、昵称与 ID 的显示偏好和通话设置；永久账号密钥保存在 IndexedDB（同时保留可导出的 SPKI/PKCS8 凭据），登录 session token 仅暂存在 sessionStorage
- **账号管理**：首次进入可选择游客或永久账号；支持模式切换二次确认、加密凭据导出/导入，以及清除页面数据或更换设备后的账号恢复；新建永久账号后在“我”页面提示导出凭据；永久账号支持设置、修改和清空昵称
- **会话同步**：游客会话列表、备注和活动时间保存在本机。游客 ID 过期后会清除对应的最近活动缓存。永久账号绑定成功后用服务端 `account_conversations` 数据恢复会话，绑定成功且连接可用时可以删除会话或保存备注
- **昵称同步与展示**：永久账号登录后通过 `bindResult` 和 `profile` 消息接收并缓存在线永久账号资料。会话列表、收到的请求、聊天标题、引用消息和预览、通话界面以及“我”的导航头像和提示文字跟随本机显示偏好，默认优先显示昵称。联系人列表固定在主行显示昵称或 ID，副行显示真实 ID。“我”的顶部名片固定优先显示昵称。两种模式都保留联系人备注，搜索支持昵称、备注和 ID。
- **历史加载**：从服务器查询消息历史记录
- **状态同步**：实时更新在线状态和未读计数
- **连接状态可视化**：在侧边栏标题显示连接状态图标（连接中/重连中/已断开/已连接）
- **延迟测量**：通过 WebSocket 心跳（ping/pong）计算并显示当前连接延迟
- **消息操作**：支持对本人消息进行编辑、撤回；编辑采用输入框回填方式，无需弹窗；界面实时更新消息内容与状态
- **已读回执展示**：在每条消息时间小字旁显示已读/未读，接收 `messagesRead` 推送后即时刷新
- **编辑时间显示**：消息编辑后，小字时间更新为编辑时间并附带“已编辑”标记
- **UID 状态显示**：实时显示 UID 剩余有效期，即将过期时带有警告标识
- **输入框交互**：桌面 Enter 发送 / 移动端 Enter 换行；粘贴保留原始换行格式；自动高度扩展；空内容禁用发送；表情面板支持搜索和分类；引用回复支持
- **文件上传**：支持图片和文件上传，预签名 URL 直传 R2；前端预检文件大小、类型，超限直接拦截；未知类型回退为 `application/octet-stream`；上传期间切换会话不会发错目标（入口会固定目标 ID）
- **WebRTC 通话**：语音/视频/屏幕共享三种固定通话模式；Android 屏幕共享通过独立本机 PeerConnection 接收视频，并将 PCM 系统音频经 AudioWorklet 转换为媒体轨道，网页麦克风仍由浏览器采集；当前会话标题、宽度随文本自适应的语音状态胶囊、按主画面比例自适应的视频/共享悬浮窗、鼠标与触摸拖动、浏览器真全屏及原生 Picture-in-Picture 画中画；屏幕源停止后通过媒体状态信令同步并降级为语音；自动/省流/标准/高清采集和发送档位；原生麦克风处理开关；前后摄像头和可用音频输出切换；通过 `RTCRtpSender.setParameters()` 控制码率与帧率上限；实时显示连接模式、RTT、发送/接收码率、分辨率、帧率、丢包和抖动；使用完整 ICE restart 自动恢复 Wi-Fi/移动网络切换

## 📊 数据库设计

### messages 表

| 字段名 | 类型 | 说明 |
| ------- | ------ | ------ |
| id | INTEGER PRIMARY KEY | 消息 ID（自增） |
| sender | TEXT | 发送者 ID |
| receiver | TEXT | 接收者 ID |
| content | TEXT | 消息内容 |
| time | INTEGER | 消息时间戳 |
| status | TEXT | 消息状态（`normal` / `recalled`） |
| edited_at | INTEGER | 编辑时间戳（未编辑为 `NULL`） |
| read_at | INTEGER | 已读时间戳（未读为 `NULL`） |
| msg_type | TEXT | 消息类型（`text` / `image` / `file`） |
| file_key | TEXT | 对象存储 Key，用于撤回时清理文件 |
| quote_id | INTEGER | 引用的消息 ID（未引用为 `NULL`） |

### account_friendships 表

每对永久账号仅一行，`sender`、`recipient` 记录申请方向，`requested_at` 记录申请时间。待处理时 `accepted_at` 为 `NULL`；仅接收方可同意或忽略。同意时在同一事务中写入确认时间和双方会话，忽略时删除申请。管理员删除账号时级联清理相关好友和申请。

删除好友时，服务端在同一事务中移除关系和双方会话，并在 `account_chat_cleanup` 登记清理任务。先将双方已登记的附件（含待确认上传）标为失效并排队删除，再读取聊天库补齐旧附件的对象键，最后删除聊天库。即使聊天库暂时无法读取，已登记的附件也会独立清理。旧附件和聊天库的清理任务保留重试，删库完成前暂停双方重新申请。服务启动时和运行中每 5 分钟补扫，R2 删除失败会重试，已签发的上传链接过期并经过宽限期后再次清理。

### account_conversations 表

用于永久账号跨设备恢复会话列表与备注。

| 字段名 | 类型 | 说明 |
| ------- | ------ | ------ |
| account_id | TEXT | 永久账号 ID |
| peer_id | TEXT | 对端 ID |
| remark | TEXT | 联系人备注（可为 `NULL`） |
| last_message_time | INTEGER | 最后一条消息时间戳（可为 `NULL`） |
| created_at | INTEGER | 会话记录创建时间戳 |
| hidden | INTEGER | 1 表示仅从本人的会话列表隐藏，0 表示显示 |

## 🌐 网络协议

### 文件上传与下载流程

文件采用**预签名 URL 直传**方式，上传和下载均不经过应用服务器中转文件流量：

单聊附件按身份存入同一个 R2 桶，前缀与本地会话数据库的目录名一致。

| 对象键前缀 | 用途 |
|---|---|
| `guest-chats/YYYY/MM/DD/` | 游客单聊的新图片和文件 |
| `account-chats/YYYY/MM/DD/` | 永久账号单聊的新图片和文件 |
| `chat/YYYY/MM/DD/` | 旧版单聊附件，历史消息继续使用保存的原始地址和对象键 |

后端在 `db/attachments/attachments.db` 登记新附件。游客和永久账号的单聊附件从服务端确认上传成功起默认保留 14 天。修改 `FILE_RETENTION_DAYS` 并重启只影响之后确认的附件。聊天记录保留文件名和到期时间，旧版未登记的文件沿用原有访问方式。

服务启动时和运行中每 5 分钟检查登记库。附件到期、消息撤回和管理员删除都会安排删除 R2 对象，失败后重试。未确认的上传在 PUT 链接失效并经过 1 小时宽限期后清理。备份或还原聊天数据库时请同时包含附件登记库。

受管图片预览和普通下载均由后端检查有效期，过期返回 HTTP 410。签名链接最多有效至附件到期。若需要限制直接访问，请使用私有桶；已有公开域名仍可直接读取尚未物理删除的对象。

#### 上传

1. 前端检查 `file.size` 是否超限，超限直接拦截
2. 客户端 `POST /api/upload/presign` 获取预签名上传 URL（后端也会校验 fileSize）
3. 客户端 `PUT` 文件到对象存储（直传 R2）
4. 客户端发送 `file_message`。后端核对上传者和会话，通过 R2 HEAD 确认实际大小，再将附件绑定到消息并通知接收方

#### 下载

1. 接收方点击文件卡片，发起 `GET /api/download?key=...&name=...`（同源请求）
2. 后端生成带 `response-content-disposition` 的 R2 预签名 GET URL，返回 307 Redirect
3. 浏览器跟随重定向直连 R2 下载，R2 返回文件流和正确文件名

```javascript
// 请求预签名上传 URL
POST /api/upload/presign
{ fileName: "photo.jpg", contentType: "image/jpeg", fileSize: 1024000, uid: "游客UID", to: "对方UID" }
// 永久账号传自己的 uid 和登录获得的 authToken

// 响应
{ uploadUrl: "https://...", publicUrl: "/api/download?preview=1&key=...", fileKey: "guest-chats/2026/05/10/...", headers: {...} }

// 请求下载（同源，download 属性生效）
GET /api/download?key=guest-chats/2026/05/10/...&name=photo.jpg
→ 307 Redirect → R2 预签名 URL（含 response-content-disposition）

// 文件消息（通过 WebSocket 发送）
{ type: "file_message", to: "peerUID", msgType: "image", content: { name, size, url, fileKey } }
```

### WebSocket 消息格式

所有 WebSocket 消息均采用 JSON 格式，常见类型包括：

```javascript
// 绑定用户
{type: "bind", uid: "user_id"}

// 永久账号绑定（必须携带登录后获得的短期令牌）
// bindResult 返回 profile、conversations、friends 和 requests（收到的未处理好友申请）
{type: "bind", uid: "p_xxx", authToken: "session_token"}

// 其他页面成功绑定同一身份后，旧连接收到以下通知，随后以 4001 关闭
{type: "sessionReplaced"}

// 游客发起在线聊天；永久账号发送好友申请，接收方在线时收到 request
{type: "request", to: "target_id"}

// 同意请求
{type: "accept", from: "requester_id"}

// 永久账号忽略申请
{type: "ignore", from: "requester_id"}

// 删除好友；双方在线时各自收到 contactDeleted，离线方下次绑定同步
{type: "deleteFriend", peerId: "peer_id"}
{type: "contactDeleted", peer: "peer_id"}

// 好友操作回执：sent / pending / incoming / friends / ignored / missing / invalid / cleaning / failed
{type: "friendResult", action: "request", peer: "target_id", result: "sent"}
// 同意成功时双方在线连接收到 accepted；离线方下次绑定恢复好友和会话
{type: "accepted", from: "peer_id", profile: {id: "peer_id", displayName: "昵称"}}

// 发送消息（可选 quoteId 引用回复某条消息）
{type: "message", to: "target_id", content: "message_content", quoteId: 42}

// 发送文件/图片消息（可选 quoteId）
{type: "file_message", to: "target_id", msgType: "image", content: {...}, quoteId: 42}

// 编辑自己发送的消息
{type: "editMessage", to: "target_id", messageId: 1, content: "new_content"}

// 撤回消息
{type: "recallMessage", to: "target_id", messageId: 1}

// 上报当前激活会话（用于已读判定）
{type: "activeChat", with: "other_id"}

// 心跳探测（客户端发送）
{type: "ping", clientTime: 1710000000000}

// 心跳回包（服务端返回）
{type: "pong", clientTime: 1710000000000, serverTime: 1710000000100}

// 获取历史消息
{type: "getHistory", with: "other_id"}

// 历史消息返回（list 中每条消息均为完整消息对象）
{type: "history", list: [{id, sender, receiver, content, time, status, editedAt, readAt, msgType, fileKey, quoteId, quoteMessage}]}

// 单条实时消息（含可选 quoteId/quoteMessage）
{type: "msg", message: {id, sender, receiver, content, time, status, editedAt, readAt, msgType, fileKey, quoteId, quoteMessage}}

// 消息被编辑
{type: "messageEdited", message: {id, sender, receiver, content, time, status, editedAt, readAt, msgType, fileKey, quoteId, quoteMessage}}

// 消息被撤回
{type: "messageRecalled", message: {id, sender, receiver, content, time, status, editedAt, readAt, msgType, fileKey, quoteId, quoteMessage}}

// 批量已读回执
{type: "messagesRead", messages: [{id, sender, receiver, content, time, status, editedAt, readAt, msgType, fileKey, quoteId, quoteMessage}]}

// 会话列表同步（永久账号）
{type: "syncConversations", conversations: [{peerId, remark, lastMessageTime, createdAt}, ...]}
{type: "conversations", conversations: [{peerId, remark, lastMessageTime, createdAt}, ...]}

// 单个会话更新 / 删除 / 备注更新（永久账号）
{type: "updateConversation", peerId: "p_xxx", remark?: "备注名", lastMessageTime?: 1710000000000}
{type: "deleteConversation", peerId: "p_xxx"}
{type: "updateRemark", peerId: "p_xxx", remark: "备注名"}

// 永久账号资料更新（服务端在绑定成功和昵称修改后广播）
{type: "profile", profile: {id: "p_xxx", displayName: "昵称"}}

// 在线用户列表
{type: "online", list: ["user1", "user2", ...]}

// === WebRTC 信令消息（服务端纯转发，附加 from 字段） ===

// 发起通话
{type: "callRequest", to: "peerUID", callType: "audio|video|screen"}

// 接受/拒绝/挂断
{type: "callAccept", from: "peerUID"}
{type: "callReject", from: "peerUID", reason: "busy|declined|error"}
{type: "callEnd", to: "peerUID"}

// 通话媒体状态变化（例如屏幕源停止后降级为语音）
{type: "callMediaState", to: "peerUID", mediaType: "audio", reason: "screen_ended"}
{type: "callMediaState", from: "peerUID", mediaType: "audio", reason: "screen_ended"}

// 通话中请求重新建立 ICE 媒体路径
{type: "callRestart", to: "peerUID"}
{type: "callRestart", from: "peerUID"}

// SDP 交换
{type: "callOffer", to: "peerUID", sdp: {type: "offer", sdp: "..."}}
{type: "callAnswer", to: "peerUID", sdp: {type: "answer", sdp: "..."}}

// ICE 候选（relay 候选额外携带 relayProtocol，供两端统一显示中继协议）
{type: "iceCandidate", to: "peerUID", candidate: {candidate: "...", sdpMid: "...", sdpMLineIndex: 0, candidateType: "host|srflx|relay", protocol: "udp|tcp", relayProtocol: "udp|tcp|tls"}}
```

### 永久账号 HTTP API

```text
POST /api/account/challenge
请求：{ publicKey }
响应：{ challengeId, challenge, accountId, created }
错误：400 公钥格式无效；429 IP 限流

POST /api/account/verify
请求：{ publicKey, challengeId, signature }
响应：{ success, accountId, sessionToken, expiresAt }
错误：400 字段格式无效；401 签名失败、请求过于频繁、IP 绑定不一致或账号已禁用

POST /api/account/profile
请求：{ accountId, authToken, displayName? }
响应：{ id, displayName }
错误：401 认证失效；400 昵称长度不在 1-20 之间；404 账号不存在
```

- `challenge` 与 `verify` 均会校验 `publicKey`、`challengeId`、`signature` 等字段长度；`verify` 还会校验 challenge 请求时的 IP 摘要是否一致
- `displayName` 传 `null` 表示清空昵称；不传则仅查询当前资料

客户端使用 Web Crypto API 生成 ECDSA P-256 密钥对并签名 challenge。私钥不会发送到服务端；导出凭据使用用户设置的密码进行 AES-GCM 加密。清除浏览器网站数据后，需要通过导入凭据重新恢复账号。

### 管理员 HTTP API

管理后台接口全部要求 `Authorization: Bearer <adminToken>`（未配置 `ADMIN_SECRET` 时全部返回 503）：

```text
POST /api/admin/login
请求：{ secret }
响应：{ token, expiresAt }

GET  /api/admin/accounts?page&size&q&status   # 账号列表（q 按 ID/昵称搜索，status: all|active|disabled）
GET  /api/admin/accounts/:id                  # 账号详情（含会话凭证、会话列表、聊天库文件）
POST /api/admin/accounts/:id/display-name     # 强制修改或清空昵称 { displayName|null }
POST /api/admin/accounts/:id/disable          # 禁用账号（踢下线并清理凭证）
POST /api/admin/accounts/:id/enable           # 启用账号
POST /api/admin/accounts/:id/revoke-sessions  # 撤销全部或指定登录凭证
DELETE /api/admin/accounts/:id                # 删除账号（连带清理聊天库与关联文件）

GET  /api/admin/chats?type=guest|account&page&size   # 会话数据库列表
GET  /api/admin/chats/messages?uid1&uid2&page&size   # 查看会话消息（明文，记录操作日志）
DELETE /api/admin/chats/message              # 删除单条消息 { uid1, uid2, messageId }（联删关联文件）
DELETE /api/admin/chats/:uid1/:uid2          # 删除整份会话数据库（联删关联文件）
POST /api/admin/cleanup/run                  # 手动触发游客过期清理

GET  /api/admin/uids                         # 当前内存中的游客 UID 列表
POST /api/admin/uids/:uid/expire             # 强制过期游客 UID（删除聊天库并断开连接，该 UID 被封锁直到服务重启）

GET  /api/admin/online                       # 在线连接列表（UID、类型、当前会话、IP、连接时长）
GET  /api/admin/stats                        # 系统统计（账号数、会话库大小、在线数、运行时长等）
GET  /api/admin/logs?page&size               # 操作日志
```

高危接口（删除账号、删除会话库、删除消息、强制过期 UID）会同步向在线客户端推送 `messageDeleted` / `chatDeleted` 事件，使双端界面即时刷新。

管理后台登录后还会建立一条 `adminBind` WebSocket 连接，服务端在数据变更时下发 `{type: "adminRefresh", topic: "accounts|chats|uids|monitor|logs"}`，页面按主题静默刷新当前页签（30 秒轮询兜底）。绑定失败返回 `adminBindResult` 并断开。

## 📅 未来计划

- [ ] 添加端到端加密与隐私保护功能（暂缓）
- [ ] 实现群组聊天功能
- [ ] 添加消息搜索与过滤
- [ ] 实现对方状态显示（如“正在输入”）
- [ ] 深色主题适配
- [ ] 实现可自定义的id过期时长

## 🔒 安全性说明

- 本应用面向演示与学习场景，虽然永久账号已经提供公钥 challenge-response 认证，并对 challenge/verify 接口做了 IP 限流、失败锁定和 IP 绑定校验，但当前仍没有端到端加密或完整的内容校验，不应直接用于敏感通信
- 永久账号的私钥只保存在浏览器 IndexedDB；服务端无法替用户找回丢失的私钥。加密凭据文件应妥善保管，建议在新建账号后立即导出备份，导入密码不会上传到服务端
- 临时 ID 是访问身份凭据；获得某个 ID 的人可能冒用该身份，24 小时过期机制只是生命周期控制，不构成隐私或身份安全保证
- 聊天内容以明文存储在服务端 SQLite，且**管理员面板可以直接查看明文消息**（会记录操作日志）；WebRTC 媒体由浏览器加密传输，但信令与普通消息仍需依赖 HTTPS/WSS 保护传输链路
- `ADMIN_SECRET` 是管理员面板唯一凭据，请使用高强度随机串并妥善保管；持有该密钥即可查看聊天明文、删除账号和消息，泄露后果远高于普通永久账号凭据
- 若启用 R2 公开读取，拥有对象 URL 的人可能直接访问文件；生产环境应评估私有对象、鉴权下载、内容校验、CSP 和限流方案

## 📝 许可证

MIT License - 详见 [LICENSE](LICENSE) 文件

## 🤝 贡献

欢迎提交问题和拉取请求！
