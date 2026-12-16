# 《万神棋局》Pantheon Gambit — 运行与开发说明 v1.0

前后端分离的完整可玩版本。后端用 **Node.js 内置模块**写成，零依赖、不需要 `npm install`；前端是纯静态页面，规则全部在服务端执行。

---

## 一、怎么跑起来（三步）

1. 确认本机装了 Node.js（任意 18+ 版本，<https://nodejs.org/>）。
2. **双击 `run.bat`**（或 `start.bat`，Windows）。看到 `万神棋局 · 后端已启动` 就成了。
3. 浏览器打开 **<http://localhost:8080/>**。

停止服务：在启动窗口按 `Ctrl+C`。换端口（Windows）：先 `set PORT=8081`，再运行 `node server.js`。

> 命令行等价写法：在项目目录执行 `node server.js`，然后访问上面的地址。

**注意**：以前「双击 `index.html`」的方式不再可用。因为现在规则在服务端、前端用 `fetch` 调 API，`file://` 协议会被浏览器的同源策略拦住。这是前后端分离的必然代价，换来的是下面这些"后续方便操作"。

---

## 二、分离之后得到了什么

| | 之前（纯网页 5 文件） | 现在（v1.0） |
|---|---|---|
| 启动 | 双击 index.html | 双击 run.bat / start.bat，浏览器访问 localhost |
| 规则在哪 | 浏览器里的 engine.js | 服务端 `shared/engine.js`，唯一权威 |
| 改数值 | 改 data.js，刷新页面 | 改 `shared/data.js`，重启服务 |
| 状态存哪 | 浏览器内存，刷新即丢 | 服务端会话 + `saves/*.json`，刷新/重启可续 |
| 前端能否作弊 | 能（控制台直接改 state） | 不能，前端只提交动作白名单 |
| 接数据库 / 多人 / 账号 | 基本要重写 | 只改后端一处，前端不动 |
| 前端独立部署 | 不行 | 已开 CORS，可放任意静态托管 |

---

## 三、目录结构

```
games2/
├── server.js              # 后端入口：静态服务 + REST API + vm 加载规则 + 文件存档
├── run.bat                # Windows 一键启动（含 Node.js 环境检查）
├── start.bat              # Windows 一键启动（简版）
├── README.md              # 本文件：运行 / API / 扩展点
├── RULES.md               # 游戏规则说明书（面向玩家与验收）
├── requirements.txt       # 运行依赖说明（Node.js 零第三方依赖）
├── GAME_DESIGN_OUTLINE.md # 游戏开发大纲 v1.0（设计规格）
├── shared/                # 【前后端共享 · 服务端权威】
│   ├── data.js            #   全部数值与内容表：CONFIG / FACTIONS / UNITS / SHOP_ODDS / STAGES
│   └── engine.js          #   纯函数规则层，绝不引用 DOM 或浏览器 API
├── public/                # 【前端 · 只负责画】
│   ├── index.html         #   页面骨架（只引用 style.css 与 main.js）
│   ├── style.css          #   样式与动画
│   ├── main.js            #   API 调用、DOM 渲染、拖放、动画循环（2D 视图）
│   ├── 3d.html            #   3D 神域视图页面（importmap + 控制台 HUD）
│   ├── three-scene.js     #   Three.js 场景 / GLTFLoader / 动画 / API 联动
│   ├── models/piece.glb   #   GLB 神格棋子模型（内嵌 piece.png 基础贴图）
│   ├── textures/          #   基础贴图 board.png（8x4 棋盘）/ piece.png
│   └── vendor/            #   本地化 three.module.js + 官方 GLTFLoader / OrbitControls
├── tools/make-assets.js   # 程序化生成 GLB 与 PNG 资产（零依赖，可复现）
└── saves/                 # 每局一个 <gameId>.json 存档
```

**依赖方向严格单向**：`shared/data.js` → `shared/engine.js` → `server.js` → HTTP JSON → `public/main.js`。前端不加载 `data.js` 或 `engine.js`，只从 `/api/config` 拿显示用的内容表、从 `/api/game/:id` 拿状态视图。

---

## 四、数据流（一次点击发生了什么）

```
玩家点「购买」→ main.js: action('buy', {slot})
             → POST /api/game/<id>/action
             → server.js 查白名单，调 api.buyUnit(state, slot)
             → engine.js 就地修改权威 state
             → engine.js getView(state) 拍成纯 JSON
             → 前端拿到 view，render() 重画界面
```

战斗推进同理：前端每 `200/倍速` 毫秒发一次 `step`，后端固定 `tick(0.2)`，**倍速只改请求间隔、不改规则步长**，所以同种子同操作结果完全一致。

前端里少数几个 `isPlayerCell / getUnitStats / countCopies / canPlacePreview` 属于**只读推导**，只用于拖放高亮和商店提示；真正的合法性判定后端会再做一遍。

---

## 五、API 清单

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/health` | 健康检查，返回版本与会话数 |
| GET | `/api/config` | 显示用内容表（CONFIG / 单位 / 阵营 / 关卡 / 概率） |
| GET | `/api/saves` | 列出所有存档 |
| POST | `/api/game` | 新建一局，返回 `gameId` 与 `view`；可传 `{seed}` |
| GET | `/api/game/:id` | 取当前状态视图；内存没有时自动从存档恢复 |
| POST | `/api/game/:id/action` | 提交动作，body 为 `{type, payload}` |
| POST | `/api/game/:id/save` | 手动落盘 |
| POST | `/api/game/:id/load` | 从存档覆盖内存状态 |

动作白名单（服务端 `ACTIONS`，前端无法调用任意函数）：

| type | payload | 对应规则 |
|---|---|---|
| `refresh` | — | 刷新商店（扣费） |
| `lock` | — | 锁定/解锁商店 |
| `buy` | `{slot}` | 购买并自动检查合成 |
| `sell` | `{uid}` | 卖出返还 `费用 × 星级` |
| `place` | `{uid, target:{zone,index}}` | 摆位 / 交换 |
| `debugGold` | — | 调试 +10 金 |
| `startBattle` | — | 生成关卡对手、应用羁绊、开战 |
| `step` | `{dt}` | 推进战斗一帧，默认 0.2 |
| `next` | — | 进入下一关 / 重试本关 |
| `reset` | — | 兼容旧入口，仅清战斗状态 |
| `restart` | — | 重开一局 |

除 `step` 外每个成功动作都会自动写存档。响应统一为 `{ok, reason, view}`。

---

## 六、后续想扩展时，改哪里

这些是"前后端分离"真正值钱的地方，每一处都在文档里有明确落点：

- **加棋子 / 调平衡 / 改羁绊阈值**：只改 `shared/data.js`（`UNITS`、`FACTIONS.tiers/bonus`、`CONFIG`）。`engine.js` 按 `effect` 类型分发，不认识具体阵营名，加阵营也不用改逻辑。
- **加关卡**：只改 `shared/data.js` 的 `STAGES`（预算 + 核心单位 + 奖励）。
- **接数据库 / 账号**：只改 `server.js` 的 `writeSave` / `readSave` / `getGame`，把文件读写换成 SQL 或云存储，`games` Map 换成按用户索引。前端与规则层完全不动。
- **做多人 / 8 人淘汰**：后端已有会话隔离与 `getView`，加房间与对阵匹配即可；`engine.js` 的战斗是纯函数，可直接复用。
- **前端独立部署**：API 已带 `Access-Control-Allow-Origin: *`，把 `public/` 放到任意静态托管，再把 `main.js` 里的相对 `/api/...` 换成后端绝对地址即可。
- **换新前端（React / 小程序）**：规则与状态全在 API 后面，表现层可整体替换。

---

## 七、常见问题

- **页面一直显示"后端未连接"**：`run.bat` / `start.bat` 没启动，或端口不是 8080。看启动窗口的提示。
- **端口被占用**：`set PORT=8081` 后运行 `node server.js`，然后访问 `http://localhost:8081/`。
- **`node` 不是内部命令**：没装 Node.js，或装了但没加进 PATH。
- **想从干净状态开始**：删掉 `saves/` 下的 `.json`，重启服务；页面里也有「重开一局」。
- **换浏览器/清了 localStorage 会丢进度吗**：不会丢存档，但会新建一局；用 `/api/saves` 找到旧 `gameId` 可以恢复。

---

## 八、验证记录（v1.0 交付时）

- 4 个 JS 文件语法检查通过；前端 32 个 DOM id 全部在 HTML 中存在。
- **无 DOM 环境 54 项断言全 PASS**：羁绊 4 类效果、正式关卡生成、结算经济、结束判定、推进与重开、getView，以及阶段 1–4 全量回归。
- **真实 HTTP 34 项断言全 PASS**：health / config / 静态资源 / 建局 / 取状态 / 权威校验 / 合成 / 摆位 / 锁定 / 开战 / 40 次 step / 结算 / 推进 / 存档 / 恢复 / 重开 / 白名单。

---

## 九、3D 神域视图（实训扩展）

对应实训要求「可以在之前的任何系统或作品中添加」+「参考技术栈：GLB 模型 + Three.js + 基础贴图 + 简单动画」，本模块**添加在《万神棋局》已有系统之上**：不新写规则、不新建后端，仍读同一个 `/api/game/:id`、同一套动作白名单、同一个 `pg_gameId` 与 `saves/<gameId>.json` 存档。2D 界面右上角有「3D 神域 ↗」入口，3D 页面也能返回 2D。

打开方式：启动后端后访问 **<http://localhost:8080/3d.html>**（或 2D 界面右上角链接）。拖拽旋转、滚轮缩放。

| 要求 | 落地 |
|---|---|
| GLB 模型 | `public/models/piece.glb`：底座 + 柱身 + 宝石尖顶，250 顶点 / 432 三角，含法线、UV、PBR 材质与内嵌贴图；由 `tools/make-assets.js` 纯 Node 手写 glTF 2.0 JSON + GLB 二进制生成，`GLTFLoader` 加载 |
| Three.js | `public/vendor/three.module.js`（0.160.0，本地化，无 CDN / 无 npm），配 `importmap` 解析 `three`；官方 `GLTFLoader.js`、`OrbitControls.js`、`BufferGeometryUtils.js` 一并本地化 |
| 基础贴图 | `public/textures/board.png`（8×4 棋盘，上冷下暖区分敌我区）与 `piece.png`（石面菱形刻纹 + 金色符文，同时内嵌进 GLB 的 `bufferView`）；均由生成脚本用 zlib 手写 PNG |
| 简单动画 | 待机浮动、按规则层连续坐标平滑移动、攻击前冲回弹、权能金光脉冲、伤害/治疗/权能飘字、死亡缩小淡出；×1/×2/×4 只改 `step` 请求间隔，`tick(0.2)` 规则步长不变 |

**架构一致性**：3D 表现层与 `public/main.js` 完全平级 —— 都只消费 `getView(state)` 的纯 JSON，不调用任何规则函数。战斗单位坐标 `x/y`、`fx` 事件、`hp/energy` 都来自服务端，画面不会与判定脱节。

### 界面完善（v1.1）

3D 页面现在可以**独立完成「招募 → 摆位 → 开战 → 结算 → 下一关」闭环**，不必回 2D 界面操作：

- **3D 投影单位标签**：每枚棋子头顶显示名称、星级、生命条与权能槽，跟随相机投影实时更新；敌方标签偏红，选中高亮。
- **底部招募区**：商店 5 格（点击购买，显示费用、阵营与已有同名数）、刷新 / 锁定按钮；备战席 8 格（点击选中）。选中棋子后点 3D 棋盘我方区格子即可上场 / 互换；点备战席空格可把场上棋子撤回。
- **点击与悬停**：`Raycaster` 选中棋子显示详情卡（阵营、定位、费用、攻击/攻速、权能描述），悬停与选中各有地面光环，阵营色底座光环常驻。
- **羁绊面板**：左侧实时显示 4 个神系的 `count/阈值` 与激活加成，数据直接来自 `view.synergies`。
- **结果反馈**：战斗结束弹出结果横幅（判定依据 + 结算金币 / 神性变化）、`RESULT` 阶段显示结算提示，`VICTORY / DEFEAT` 有结束覆盖层与重开按钮。
- **氛围**：星尘粒子、地面金色光环呼吸、入场镜头缓降、命中弹跳、权能金光脉冲与飘字。

**验证**：`three-scene.js` 语法检查通过；38 个 DOM id 无缺失；importmap 与 3 个模块引用齐全；真实 HTTP 校验资源/接口（含 `.glb` 返回 `model/gltf-binary`）全部 200；用官方 `GLTFLoader` 解析 GLB 成功（1 mesh / 1 material / 1 texture，法线、UV、贴图齐全）；**3D 界面所依赖的 API 闭环 16 项断言全 PASS**（购买 / 摆位 / 锁定 / 刷新 / 开战 / step 至结束 / `RESULT` 阶段 / 结算明细 / 羁绊 / 下一关回到 `PREP`）。资产可随时用 `node tools/make-assets.js` 重新生成。
