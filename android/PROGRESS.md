# 进度存档（APK 改造）

> 用途：记录每一步做了什么、结论是什么、坑在哪。换一台机器 / 换一个 agent 接手时，
> 从这里就能接着往下做，不需要重新摸索。
> 最后更新：2026-11-07

## 一句话现状

网页版五子棋已封装成**已签名的 Android 安装包**，本地电脑可直接构建，产物：
`android/build/gobang-release.apk`（包名 `com.dazhe.gobang`，版本 **1.1.0**，约 8 MB）。

- **1.0.0 已在用户真机上安装并正常游玩**（阶段一验收通过）。
- **1.1.0 是第二阶段产物**：App 化界面皮肤 + 人机难度重排（新增更强「困难」引擎）+ 作者版权信息，
  已构建、已做无设备自检（0 报错 / 无溢出 / AI 单测 8 项全过），**等待用户真机验收**。

## 目标与约束（来自用户）

1. 把 `F:\Online-Gobang-main\Online-Gobang-main` 下的网页项目重写成能装到手机的 APK；
2. 尽量做成能上架安卓应用商店的形态（包名、图标、签名、版本号要齐）；
3. **不要提交 git**；
4. 每一步都要保存进度（即本文件 + README + 构建脚本）；
5. 联机对战：用户暂时没有公网服务器，要求「先保留入口」，测试时先用本机；
   因此做成 **应用内可填写服务器地址**，其余模式（本地 / 人机 / 残局）完全离线可玩。

## 技术选型（已定，不要轻易改）

| 项目 | 选择 | 原因 |
| --- | --- | --- |
| 封装方式 | 原生 WebView 壳 + 本地回环 HTTP 服务 | 不用 Capacitor/Cordova，零第三方依赖，离线可构建 |
| 构建系统 | 纯脚本（aapt2 + javac + d8 + zipalign + apksigner） | 不需要 Gradle，也不需要访问 maven.google.com（本机 `dl.google.com` 被拒，Gradle 方案会卡死） |
| 页面来源 | `http://127.0.0.1:8765/www/index.html` | `file://` 会被 CORS 挡 `fetch()`（音效预加载要用），且 localStorage 不可靠 |
| 端口 | 8765，占用则依次 8766~8770 | 端口固定 ⇒ Origin 固定 ⇒ 战绩 localStorage 不会因为重启而丢 |
| 资源路径 | assets 里 `www/` 与 `Resources/` 平级 | 页面里原本就是 `../Resources/xxx`，平级放置后**网页代码一行都不用改** |
| targetSdk | 34（compileSdk 35，minSdk 21） | 34 不强制 edge-to-edge，WebView 布局最稳；后续升 35 需处理系统栏内边距（见待办） |
| 签名 | 自签 RKSA2048/PKCS12，有效期 10000 天 | 国内商店可用；密钥在 `android/signing/`，**丢了就不能覆盖升级** |

## 目录结构

```
> Online-Gobang-main\                 ← 网页项目本体（阶段一未改动；阶段二改了 index.html/game.js 并新增 app.css）
> ├─ index.html / game.js / style.css
> ├─ app.css                         ← 阶段二新增：App 化皮肤层（在 style.css 之后加载，只覆盖视觉）
├─ server.js / package.json        ← 联机服务端（部署在服务器上，不进 APK）
├─ Resources\                      ← 图片与音频（构建时复制进 APK）
└─ android\                        ← 本次新增，全部打包相关的东西都在这
   ├─ build.ps1                    ← 一键构建（离线）
   ├─ PROGRESS.md                  ← 本文件
   ├─ README-Android.md            ← 重建 / 改配置 / 移植说明
   ├─ app\src\main\
   │   ├─ AndroidManifest.xml
   │   ├─ java\com\dazhe\gobang\
   │   │   ├─ MainActivity.java    ← WebView、返回键、服务器地址对话框、JS 桥
   │   │   └─ LocalServer.java     ← 127.0.0.1:8765 资源服务（支持 Range / 注入）
   │   ├─ res\                     ← 图标、主题、颜色、应用名
   │   └─ assets\                  ← 构建时生成：www\ + Resources\ + shell\android-shell.js
   ├─ test\                        ← 不需要设备的自动化检查
   │   ├─ LocalServerSmokeTest.java   17 项断言（路由/注入/Range/404/穿越）
   │   ├─ cdp-check.mjs               手机视口渲染 + 控制台错误 + 截图
   │   ├─ cdp-play.mjs                真开局、真落子、返回键钩子
   │   ├─ ai-engine-test.mjs          困难 AI 引擎单测（战术 + 提前拦截 + 新旧对打）
   │   ├─ ui-shots.mjs                逐屏截图 + 布局自检（溢出/报错/按钮出界）
   │   └─ run-smoke-test.ps1
   ├─ signing\                     ← 签名密钥 + 口令（务必备份）
   ├─ docs\                        ← 上架清单、512 图标、预览图
   └─ build\                       ← 产物（每次构建会整体重写）
```

## 环境（本机实测）

- JDK：`C:\Program Files\Java\jdk-11`（11.0.29，含 javac；另 PyCharm 自带 JBR 21 可备用）
- Android SDK：`F:\Android\android-sdk`
  - `platforms\android-35\android.jar`（原本就有）
  - `build-tools\34.0.0\`（本次从腾讯镜像下载 `build-tools_r34-windows.zip`，58 MB，解压后重命名为 34.0.0）
- 没有 Gradle、没有 adb、没有模拟器；`git` 命令也不存在（用户也要求不提交 git）
- 网络：`dl.google.com` 连不通；`mirrors.cloud.tencent.com/AndroidSDK`、`api.adoptium.net`、npm 正常

## 分步记录

### 步骤 1｜摸清网页项目（完成）
- `index.html` + `game.js` + `style.css` 纯静态；`server.js` 是 Node WebSocket 联机服务（`ws` 依赖，端口 8081）。
- 资源引用是 `../Resources/...`（从站点根算起的写法）。
- `game.js` 里 `fetch()` 预加载音效、`localStorage` 存战绩、`location.hostname` 推导 WS 地址，
  且预留了 `window.GOBANG_WS_URL` 覆盖入口 → 封装时从外部注入地址是官方支持的姿势。
- 结论：**页面与资源必须走 http 源**，不能用 `file://`；联机地址必须可注入。

### 步骤 2｜搭工程骨架（完成）
- 包名 `com.dazhe.gobang`，应用名「五子棋-这谁绷得住」，versionCode 1 / versionName 1.0.0。
- 主题：Material Light NoActionBar，状态栏/导航栏用棋盘木色 `#B58863`，启动背景同色（不闪白）。
- 图标：`tools\make-icons.ps1` 用 GDI+ 现画（木色圆角底板 + 网格 + 黑白子），
  输出 5 档 mipmap + 自适应图标前景 + `docs\icon-512.png`（商店上传用）。可重复执行。

### 步骤 3｜WebView 壳 + 本地资源服务（完成）
- `LocalServer.java`：`127.0.0.1` 固定端口、GET/HEAD、MIME、Range(206)、路径穿越拦截、404。
  响应头统一 `Cache-Control: no-store`（防「升级了还显示旧页面」）。
- `index.html` 由服务端在内存里注入两段：
  - `window.GOBANG_APP=true; window.GOBANG_WS_URL='...'`（head）
  - `<script src="/shell/android-shell.js">`（body 末尾）
  原文件不改，网页版照样能直接跑。
- `android-shell.js`：在「联机对战」弹窗加一行「服务器地址：xxx（点此设置）」；
  返回键先关最上层弹窗；切回前台恢复 BGM；禁长按菜单。
- `MainActivity.java`：WebView 配置（DOM storage、混合内容允许、关掉强制反色、禁缩放）、
  JS 桥 `AndroidApp`（取/存服务器地址、弹原生设置框、Toast、退出）、返回键二次确认。
- 坑 1（已修）：`new String(bytes)` 用平台默认字符集，中文 Windows 是 GBK，
  注入后页面中文变乱码。已改成显式 UTF-8。
- 坑 2（已修）：`Executors.newFixedThreadPool(4)` 在图片/音效并发时会排队，加到 8。

### 步骤 4｜离线构建脚本（完成）
`build.ps1` 七步：同步网页资源 → aapt2 compile → aapt2 link（**不带 -A**）→ javac →
d8 → 自己写 assets/classes.dex + zipalign → apksigner 签名 + 校验。
- 坑 3（已修，很关键）：Windows 下 `aapt2 link -A assets` 会写出带反斜杠的 zip 条目
  （`assets/Resources\board.png`），Android AssetManager 按正斜杠查找 → 全部 404、棋盘空白。
  现在改为用 .NET ZipArchive 自己写条目，并**在脚本里加了断言**：条目名出现反斜杠直接构建失败。
- 首次构建产物 8.0 MB，`apksigner verify` v1/v2/v3 全通过。

### 步骤 5｜不需要设备的自动化验证（完成）
1. `test\run-smoke-test.ps1`：桌面 JVM 跑 `LocalServer`（用 stub 替掉 `AssetManager`/`Log`），
   17 项断言全过：首页 200、注入生效、CSS/JS MIME、棋子图/音频可取、Range 206、
   404、路径穿越被拦。
2. `test\cdp-check.mjs`：Chrome CDP 模拟 393×852 手机视口 →
   `scrollWidth == innerWidth == 393`（无横向溢出）、棋盘 393px 自适应、
   `board.png` 实际从 `/Resources/board.png` 加载成功、音效/10 张棋子图正常、
   `GOBANG_APP/GOBANG_WS_URL/服务器地址行/返回键钩子` 全部存在、**0 条 JS 报错**。
3. `test\cdp-play.mjs`：真的点「开始游戏」（计时从 19 开始走）、棋盘中央落子成功、
   联机弹窗里的服务器地址行文本正确、`AndroidBackPressed()` 返回 true 能关弹窗。
- 坑 4（非代码问题）：本机 headless Chrome 的窗口宽度被 Windows 钳到最小 476，
  用 `--window-size=412` 截图会被裁切，看起来像布局溢出 —— 用 CDP 的设备模拟才是准的。
- 预览图：`docs\preview-phone.png`（首屏）、`docs\preview-playing.png`（对局中）。

### 步骤 6｜签名与产物（完成）
- `tools\make-keystore.ps1` 生成 `signing\gobang-release.jks`（PKCS12，别名 `gobang`，
  口令写在 `signing\keystore-info.json`），证书 SHA-256：
  `08:D5:F9:50:37:B9:D4:80:B4:ED:18:B2:1C:EF:BB:6B:E4:4D:E3:93:EB:BE:48:6D:60:11:1B:5B:69:23:9F:DB`
- 构建出的 APK 经 `apksigner verify` 确认 v1/v2/v3 三种签名方案全部通过。

### 步骤 7｜上架合规：首启隐私政策（完成）
- 国内商店按工信部要求必须「同意后才采集、不同意可退出」，因此加了首启弹窗：
  `同意并继续` / `不同意并退出` / `查看完整政策`（全文读 `assets/legal/privacy-policy.txt`，可滚动）。
  同意状态存 SharedPreferences（`privacy_accepted`），只弹一次。
- 隐私全文与商店需要的文案见 `docs\上架清单.md`，其中「开发者联系邮箱」需要你替换成真实邮箱。
- 重新构建后产物：`android\build\gobang-release.apk`（8.0 MB，35 个 assets 条目），
  SHA256 `B59FCE36EB153DD71DB371D4C490B16B03AB644F00210920FD8BDE5CFF6CB75C`，
  详细值同时写在 `build\build-info.txt`（每次构建更新）。

## 第二阶段（1.1.0）：App 化界面 / AI 难度重排 / 版权信息

> 用户的三个阶段二诉求（原话大意）：
> 1. 「做成 apk 了，做得像那种应用一样」，不能和网页版一模一样；
> 2. 「把困难难度移给中等，困难难度变得更难」，并修掉「玩家连成 3 子以上才开始拦」的滞后，
>    要「边阻拦边为自己营造更容易获胜的阵型」；
> 3. 作者 ZhengQianXu / 2059984809@qq.com / https://github.com/ZhengQianXu，版权信息按此落地，「缺什么告诉我」。

### 步骤 8｜界面 App 化（完成）

策略：**新增覆盖层，不改原样式**。新建根目录 `app.css`（约 760 行），在 `index.html` 里
`style.css` 之后加载，只覆盖视觉、不动任何 ID / DOM 结构 → 逻辑零风险，`style.css` 原样保留。

- 配色：米白底 `--app-bg:#F2EEE6` + 顶部浅色晕；墨绿主色 `--accent:#2F6B52`、
  危险红 `--danger:#B23E37`、金 `--gold:#B0842A`；整套深色变量写在 `prefers-color-scheme: dark`。
- 字体：去掉衬线，换 `HarmonyOS Sans SC → MiSans → PingFang SC → Source Han Sans SC → 微软雅黑`。
- 卡片化：`.game-header`（回合胶囊 + 执黑徽章 + 等宽数字计时块）、`#aiLevelBar`、
  `.pieces-tray`、`.board`（白卡纸边框 `0 0 0 7px #FFFFFF` + 双层投影）全部变成白卡 + 柔和投影。
- 分段控件：`.mode-bar` 做成 iOS 风格分段控件（容器胶囊 + 选中态墨绿实心）。
- 弹窗改 bottom sheet：`.popup` 上圆角 24px、`sheetUp` 动画、`::before` 画 40×4 拖拽把手、
  底部 `env(safe-area-inset-bottom)`；遮罩 `backdrop-filter: blur(3px)`；
  宽屏（桌面浏览器）媒体查询下回落成居中对话框。
- 按钮层级：主操作（开始游戏 / 单按钮弹窗的「关闭」/ 按钮组最后一个）墨绿实心，
  次操作白底描边，危险操作红字。
- 原生侧同步：`MainActivity` 的 `BG_COLOR` 常量改成 `bgColor` 字段，取 `R.color.brand_bg`；
  `values\colors.xml` 的 `brand_bg` 改 `#F2EEE6`；新增 `values-night\colors.xml` 与
  `values-night\styles.xml`（深色状态栏/导航栏、`windowLightStatusBar=false`）。
  WebView 的 `setForceDark(OFF)` / `setAlgorithmicDarkeningAllowed(false)` 保持不动。
- `index.html`：加 `<link rel="stylesheet" href="app.css">`；`aiNormal` 文案「普通」→「中等」。

本阶段视觉核查后又补了 5 处（都是截图里看出来的真问题，不是猜的）：

1. **白子在白卡上看不见**（棋子托盘里白方只剩几个黑字）→ `.pieces` 加浅木色衬垫 `#F2E7CF` + 圆角，
   `.piece-item img` 加 `drop-shadow`，黑白子都能立在托盘上。
2. **6 枚胶囊挤一行会换行**（「计时：20秒」被甩到第二行居中，很难看）→ 拆成两行（规则/关于/战绩 +
   音乐/音效/计时），每行 3 枚等分。
3. **弹窗里的「关闭」是小按钮贴在左下角** → `.popup > .ctrl-btn`（直接子元素）通栏墨绿实心。
4. **按钮组最后一个不显眼**（战绩弹窗里「关闭」和「清空战绩」一样淡）→
   `.confirm-actions .ctrl-btn:last-child:not(.confirm-ok)` 做成主色实心；`#confirmOverlay .confirm-ok` 仍是红色。
5. **联机弹窗里「创建房间」被拉满整行、还有一条空白色块** → `.room-actions .start-btn` 改为按内容撑开；
   `.online-status:empty` 时不占位；复选框 `accent-color` 跟随主色。

### 步骤 9｜人机难度重排 + 更强的「困难」引擎（完成）

改的是 `game.js`（AI 段约 L1060–1600，含 BEGIN/END 标记）：

- `AI_LEVELS` 重排：**原「困难」= 现在「中等」**（`normal` 与 `hard` 配置字面相同，
  都是旧困难那套 `atkW:1.0, defK:1.0, ctr:1.2, topN:1, line:[0,0,4,14,40,120], def:[0,0,2,16,60,200]`），
  真正的差异由 `aiMove()` 里的分支决定 → 老的残局关卡仍然按旧强度生成，可解性不变。
- `activeAiLevel()`：残局模式由「固定 hard」改成**固定 normal**，理由写在注释里
  （残局是按旧困难 AI 真实对弈生成并验证过的，换新引擎会改变可解性）。
- 新增独立引擎块 `/* ===== 困难 AI 引擎 BEGIN ===== */ … END */`：
  - `haEvalPoint`：对经过该点的四个方向、每个五格窗口逐一评分，用 `seen` 排除同字重复，
    统计 five/four/three/two，`five*1e7 + four*2e5 + three*900 + two*60`，双冲四 +4e6、双活三 +2200；
  - `haBestAt`：一个点 5 种字各算一次取最优（本作规则：五连要 5 个**不同字**）；
  - `haCandidates`：已有棋子周围 2 格内的空点，空盘给天元；
  - `haChooseMove`：先看自己一步能成五就直接赢；把对方「下一步能成五」的点全部收集，
    在其中挑自己落子收益最大的点去堵（**不是简单堵死，而是顺手把自己的阵型做厚**）；
    否则 `rank = my + opp*0.85` 排序取前 14，逐个模拟落子后重算对方最强回应
    `value = my - oppBestAfter*0.92 + centerBonus`，取最大。
- `aiMove()`：在「1) 自己一步赢」之后、「对方一步赢要堵」之前插入
  `if (activeAiLevel() === 'hard') { var hardPick = haChooseMove(...); … }`，
  原来的找赢/找堵顺延为 2)/3) → 简单/中等行为完全不变，困难换引擎。
- 提前拦截的效果：不再依赖「对方已经三连」才反应，评分本身会给「对方将形成活三/冲四」的点高分，
  并在候选点里直接比较「我下这里 + 对方最强回应」的净收益。
- 顺带统一命名：残局面板的三档标题由「简单/普通/困难」改成「简单/中等/困难」，
  面板说明文字与 `game.js` 内部注释里提到「普通难度」的地方一并改成「中等」，避免和 AI 难度名打架。

### 步骤 10｜作者与版权信息（完成）

- `game.js` 顶部（`ROUND_TIME` 之后）新增：`APP_VERSION='1.1.0'`、`APP_AUTHOR='ZhengQianXu'`、
  `APP_EMAIL='2059984809@qq.com'`、`APP_GITHUB='https://github.com/ZhengQianXu'`、
  `APP_COPYRIGHT='© 2026 ZhengQianXu 保留所有权利'`。
- 「关于」弹窗重写：应用名 + 版本 + 作者 + 邮箱 + GitHub + 版权行 +
  「未经作者许可，不得转载、二次分发或用于商业用途。」+ 联系作者的引导语。
- `assets/legal/privacy-policy.txt`：第七节把占位符 `<请填写你的联系邮箱>` 换成真实开发者信息
  （开发者 / 邮箱 / 主页），新增第八节「著作权」（应用名、著作权人 ZhengQianXu、© 2026），更新日期 2026-11-07。
- 版本一致性：`AndroidManifest.xml` versionCode 1→**2**、versionName 1.0.0→**1.1.0**，
  并在 `build.ps1` 加了断言：`game.js` 的 `APP_VERSION` 必须等于 manifest 的 `versionName`，不等直接构建失败。

### 步骤 11｜阶段二的验证（完成）

1. `test\ai-engine-test.mjs`（纯 Node，约 1 分钟）：按 BEGIN/END 标记从 `game.js` 抠出引擎块，
   用 `new Function('var BOARD_SIZE=15;\n' + 块 + ...)` 独立加载 —— 保证**测的就是打进 APK 的那份代码**；
   内联复刻旧 hard 算法当陪练。
   结果 **8 项断言全过**：战术 4/4（自己四连必成五、对方四连必堵、对方活三必堵端点或造冲四、空盘落天元）、
   提前拦截用例「白方最强一手」落子前 4960 → 落子后 960、压制点距威胁线 ≤2 格、40 子单步 7.4 ms；
   **新旧对打 6 局，新引擎 6:0 全胜**（13/24/29/12/29/12 手取胜，黑白先手各 3 局）。
2. `test\ui-shots.mjs`：CDP 393×852 @3x 逐屏截图（首屏 / 人机+难度条 / 对局中 / 关于 / 规则 / 战绩 / 残局 / 联机），
   每屏检查 `scrollWidth == innerWidth`、底部按钮不出界、收集 JS 报错。
   结果：**0 条 JS 报错、无横向溢出、controls 底边 842 < 852**。
3. `test\run-smoke-test.ps1`：17/17 通过（阶段二没碰原生服务，回归确认）。
4. `test\cdp-check.mjs`（跑在 LocalServer 注入后的页面）：`GOBANG_APP/GOBANG_WS_URL/返回键钩子`
   全部在，棋盘 357px、10 张棋子图与音频正常加载，0 报错。
5. 产物：`build/gobang-release.apk` 8.0 MB、36 个 assets 条目（含 `www/app.css`）、
   versionCode 2 / versionName 1.1.0、apksigner v1/v2/v3 全 true。
   当前 SHA256 `66805CC9149974B95C24DAB7FAFE76CE10106625CE4AB304847F995054348E01`
   （每次构建都会变，以 `build/build-info.txt` 为准）。
   另外核对过：APK 内 `assets/www/{app.css,index.html,game.js}` 的 SHA256 与仓库根源文件逐一相同，
   确认打进去的就是最终代码（避免「改了但没进包」）。

> 本轮踩的两个坑（已在脚本里修掉，别再踩）：
> - **`android\app\src\main\assets\` 是构建产物**：改完网页代码若直接起 http 服务截图，
>   测到的还是上一版。必须先 `build.ps1`（脚本会把 `index.html/game.js/style.css/app.css` 同步进 assets）。
> - **Chrome 会缓存同 origin 的旧页面**：`ui-shots.mjs` 里已加 `Network.setCacheDisabled({cacheDisabled:true})`，
>   否则测到的是上一版 CSS（表现：改了布局但截图完全没变）。
> - 另外该游戏落子是「点一次选中、再点同一点才落子」，脚本里必须连点两次；
>   想看残局/联机弹窗必须先点「结束游戏」+ 确认退局，否则被「正在对局中」的守卫拦成一条提示。

## 步骤 12｜按用户验收反馈调整的收尾（完成）

用户装到真机后提了两点：**棋盘不够宽**（希望接近占满屏宽）、**结算画面偏下**（要居中）。

- 棋盘加宽：`.game-container` 左右内边距 14px → 8px、`.board-wrapper` 左右内边距 4px → 0，
  棋盘由 357×357 变为 **377×377**（393 视口下两侧各留 8px，约 96% 屏宽）。
  棋盘尺寸本来就由 `game.js:resizeBoard()` 按容器宽高取 min，所以只改 CSS 即可，不用动 JS。
- 同时去掉棋盘的白色描边环（原 `0 0 0 7px #FFFFFF` 的 spread；后来 5px 也不行）：
  近满宽时白环几乎贴在屏幕边缘，看着像被裁切；改成纯柔和投影 + 圆角 16px，
  板子外沿和卡片对齐在 8px，视觉更干净。
- 结算画面：`.overlay` 在阶段二被统一改成 `align-items:flex-end`（做底部抽屉），
  顺手把 `#victoryOverlay` 也拉到底部了。现在 `#victoryOverlay` 显式
  `align-items:center; justify-content:center` + 上下各 18px 安全区内边距，恢复居中。
- `test/ui-shots.mjs` 新增 `09-victory` 截图与断言：把结算层翻出来塞一张占位图后量几何，
  `|上下留白| > 40px` 判为「不居中」。实测 boxTop=191 / boxBottom=661（视口 852），上下各 191px，通过。

## 步骤 13｜1.2.0：棋盘全模式吃满宽度 / 棋子选中态 / 服务器只填 IP（完成）

用户真机反馈三条：非本地模式下棋盘比本地模式窄；棋子选中态看不出来；联机地址不该让玩家输一整串。

### 一、棋盘宽度（根因是「高度」不是「宽度」）

`resizeBoard()` 取 `min(容器宽, 容器高)`，所以纵向紧一点棋盘就被压成小方块。三个叠加因素：

1. **WebView 文本自动放大（text autosizing）**：`setUseWideViewPort(true)` 下 WebView 会按屏幕密度把字号
   按 1.5~2 倍重排，真机上每一行都比设计高很多 —— 用户截图里「本地对战」四个字明显比
   `build/ui` 截图里同样字号的大一号，就是它。修：`WebSettings.setTextZoom(100)`，
   并在 `app.css` 的 `html` 上加 `-webkit-text-size-adjust: 100%` 兜底。
2. **悔棋被挤到第二行**：`style.css` 的 `.ctrl-row` 是 `flex-wrap: wrap`，闲置态文案「悔棋(黑3/白3)」
   一长就换行，白吃 30+ px 高度，也让「本地待开」比「本地对局中」更矮。
   修：`app.css` 里 `.ctrl-row { flex-wrap: nowrap }` + 按钮 `min-width: 0`，三个主按钮统一 `flex: 1 1 0`。
3. **人机难度条 / 联机状态条**额外占 40~57 px。修：整条链路统一瘦身
   （header 58→52、模式条 45→41、托盘 75→66、主按钮 13px→12px padding、gap 10→8）。

另外加了 `@media (max-height: 700px)` 兜底档（header 40、棋子 22px、难度条更薄），
矮屏也不会退化。新增审计脚本 `test/board-width-audit.mjs`，把
`393×852 / 360×780 / 360×720 / 360×640 / 320×568 / 412×915` 六种视口 ×
`本地待开 / 人机待开 / 人机对局中 / 残局待开 / 本地对局中` 五种状态全量量一遍，
判据是「棋盘宽度必须等于容器内容宽」。实测：**620dp 以上视口 30/30 项全部吃满宽度**；
320×568（4.7 寸老机）在难度条全开时仍差 25px，作为已知限制写在脚本注释里。

### 二、棋子选中态

原来 `app.css` 把选中态从原版的「金色 3px 环」压成了 `scale(1.08)` + 2px 墨绿细环，比网页版还弱。
现在：`scale(1.14)` + 白色内环 2px + 墨绿外环 4.5px + 右下角 15px 对勾徽标，未选中 `opacity: 0.9`，
选中项自身 `z-index: 2`。同时把 `.pieces` 的 `overflow: hidden` 改成 `visible`，否则外扩光环会被裁掉。

### 三、联机服务器地址只填 IP

`MainActivity.normalizeWsUrl()`（新增，带 BEGIN/END 标记便于抽取测试）：

| 玩家输入 | 存下来的值 |
| --- | --- |
| `192.168.1.10` | `ws://192.168.1.10:8081` |
| `192.168.1.10:9000` | `ws://192.168.1.10:9000`（自带端口不再补） |
| `http://1.2.3.4` | `ws://1.2.3.4`（不补端口，因为显式协议） |
| `https://game.example.com` | `wss://game.example.com` |
| 空 / 全空格 / `//` / null | 空（清空，不存半截） |

`displayHost()` 反向做回显：输入框里只显示 `192.168.1.10`，默认端口不写（非默认端口保留）。
对话框标题/提示改成「只填 IP 或域名即可，例如 192.168.1.10（端口默认 8081，协议会自动补 ws://）」，
保存后 Toast 直接显示补全后的完整地址，玩家能确认系统补成了什么。
`android-shell.js` 的弹窗行文案变成「服务器地址：192.168.1.10（端口默认 8081，点此修改）」，
未设置时是「未设置（点此填 IP）」。

验证：`test/UrlNormalizeTest.ps1` —— 按 BEGIN/END 抠 `MainActivity` 的真实实现编译成独立类，
**19 条断言全过**（纯 IP / 自带端口 / IPv6 方括号 / https→wss / 尾斜杠 / 空值 / 回显往返）。

### 四、版本与产物

versionCode 2→**3**，versionName 1.1.0→**1.2.0**（`game.js` 的 `APP_VERSION` 同步改，`build.ps1` 的一致性断言通过）。
APK 8.0 MB，SHA256 `A6575A2F2E6E80A05A5A4201A2093FEF2F72A5709C3A562CB5741FEACDBE57D6`，
`apksigner verify` v1/v2/v3 全 true，包内 `app.css / index.html / game.js / android-shell.js`
四个文件 SHA256 与源文件逐个比对全部 MATCH。冒烟 17/17、AI 8 断言、界面截图 0 报错。

## 步骤 14｜1.2.1：主动体检（找出 6 个问题，全部修掉）

用户提「检查一下有没有可优化的地方或隐藏问题」，做了一轮静态 + 运行双线体检：
读 Manifest / 资源体积 / 图片实际像素，新写 `test/layout-audit.mjs` 跑
`393×852 深浅色 / 320×568 / 360×640 / 852×393 横屏 / 768×1024 平板 / 矮屏结算 / 关于版本号`，
再复跑 `board-width-audit`（6 视口 × 5 状态）、`UrlNormalizeTest`（19 断言）、
`ai-engine-test`（8 断言）、`run-smoke-test`（17 项）。

### 修掉的问题

1. **横屏会把棋盘压成 115px 小方块**（真机横过来就是这样，因为 Manifest 没锁方向，
   852×393 时容器只剩 123px 高）。修：`android:screenOrientation="portrait"`。
   棋盘类游戏单列布局横屏本来无解，锁竖屏比硬拗横屏布局稳。
2. **`allowBackup="true"` 与隐私政策自相矛盾**：政策写「数据只保存在你手机本地」，
   但开着系统备份会把 SharedPreferences 和 WebView 的 localStorage（战绩）同步到云端。
   修：改 `false`。
3. **端口漂移会静默丢战绩**：localStorage 按 Origin 存，`127.0.0.1:8765` 和 `:8766` 是两个网站。
   原来只要 8765 被占（别的应用、或调试残留），战绩就"消失"。
   修：`MainActivity` 把成功启动的端口存进 `gobang_settings/local_http_port`，
   下次优先复用它；`LocalServer` 新增 `preferredPort` 参数并排到候选首位。
4. **运行中切换系统深浅色，原生窗口底色不跟着变**
   （`configChanges` 含 `uiMode` → Activity 不重建 → `bgColor` 还是旧值，
   页面已变深、背后仍是浅底，边缘会闪一条亮边）。
   修：`onConfigurationChanged()` 里重新读 `R.color.brand_bg` 并 `webView.setBackgroundColor`。
5. **深色模式下「悔棋」禁用态几乎看不见**：`--surface-sink(#1B1712)` 与页面底色 `#16130F`
   几乎同色，只剩灰字浮在背景上。修：加 `box-shadow: inset 0 0 0 1px var(--line)`（不占布局）。
6. **体检脚本自身两个测量 bug**（会误报/漏报）：关于弹窗版本号写死成 1.2.0；
   矮屏结算量到 59px 高（因为结算图平时没有 `src`，盒子是塌的）。
   修：版本号改为从 `game.js` 的 `APP_VERSION` 读；结算先挂上 `victory.jpg` 再量，
   实测 360×640 下 `92 / 457 / 92`（居中）。

### 登记但本轮不改（有成本或需用户决策）

- **棋盘图分辨率偏低**：`board.png` 888×888，显示时 377 CSS × dpr3 = 1131 设备像素，
  等于放大 1.27 倍，格子线在 3x 屏上略软。要彻底解决得重画 1776×1776（包体 +约 2 MB）。
- **包体 8 MB 里 6.8 MB 是媒体**（bgm.mp3 4.6 MB 占 58%）。启动时 `preloadSounds()` 会把
  8 个音效全部 `decodeAudioData` 常驻（含 victory 553 KB / defeat 385 KB 解成 PCM 数 MB）。
  低端机若要更省内存，可改成首次播放时懒加载。目前实测无卡顿，故不动。
- **targetSdk 34**：2026 年国内商店普遍要求 35，升级需重新验证一遍 WebView 行为（风险中等）。
- **320×568 人机模式棋盘仍窄 25px**：已加 `max-height:700px` 兜底档，属已知限制。
- **上架硬门槛没动**：软件著作权、游戏版号、ICP 备案 + 域名、隐私政策公网 URL、
  商店开发者账号、真机截图 —— 这些都需要你本人办，见 `docs/上架清单.md`。

### 本轮产物

versionCode 3→**4**，versionName 1.2.0→**1.2.1**。
APK 8.0 MB，SHA256 `CA9F83C8192DD7D0CF0713FB6B2F88E23F4FFD27898E3736AC413D649C19B155`，
签名 v1/v2/v3 全 true，Manifest 核对 `screenOrientation=portrait` / `allowBackup=false` /
`versionCode=4`，包内四个资源文件 SHA256 与源文件全 MATCH。
回归：AI 8/8、URL 19/19、冒烟 17/17、棋盘宽度 620dp+ 30/30、截图 0 报错、深色/矮屏/平板无异常。

## 步骤 15｜仓库瘦身（约 49 MB → 18.9 MB）

用户要求「删掉用不到的文件，别占空间」。删之前先核对：`assets\Resources` 与根目录 `Resources`
的 30 个文件 SHA256 逐个一致（纯拷贝），`build\ui` / `build\audit` 都是脚本可重出的截图，
打包中间件（payload/aligned/unsigned apk、res.zip、classes、dex、gen）build.ps1 每次都会重建。

删掉的：根目录误跑产生的 `build\`（3.8 MB）、`android\build\ui`（3.8 MB）、`android\build\audit`（1.9 MB）、
`payload.apk` + `aligned.apk`（各 8 MB）、`unsigned.apk` / `res.zip` / `*.idsig` / `classes*` / `dex` / `gen`、
`assets\www` + `assets\Resources`（8.1 MB，构建自动恢复）、临时脚本 `test\probe-flex.mjs`、
`%TEMP%\gobang-cdp-ui`（15.1 MB 的 headless Chrome 配置）。

保留：`build\gobang-release.apk`（8 MB，SHA256 未变）、`build-info.txt`、`docs\*`（上架图）、
`test\*`、`tools\*`、`signing\*`、根目录网页源码与 `Resources`、`node_modules`（测试脚本要用的 `ws`）。

注意：清掉 `assets\www` / `assets\Resources` 后，**必须先跑 `build.ps1`**，截图与体检脚本才有页面可访问。
已在 `README-Android.md` 顶部写明。

## 待办 / 下一步（按优先级）

1. **1.1.0 真机验收**（等用户）：覆盖安装（不要卸载，验证既能覆盖又保留战绩）后检查
   —— 新界面字体/卡片是否正常、深色模式下是否可读、「关于」弹窗是否显示作者与版权、
   困难难度是否明显强于中等、白子在托盘上是否看得清、系统返回键是否正常。
   本机没有 adb/模拟器，这一步只能你在手机上做。
2. **联机实测**：电脑上 `node server.js`（8081），手机与电脑同一 Wi-Fi，
   应用内填 `ws://<电脑内网IP>:8081`（Android 9+ 明文已放行），验证建房/加入/匹配。
   要上架的话必须部署到公网并配 wss（需要域名 + 证书），否则联机模式在商店包里等于摆设。
3. **版号问题（最关键）**：国内商店把棋牌类当游戏管，普遍要求版号，个人开发者基本过不了。
   详见 `docs\上架清单.md` 第二节，先问清楚再决定投不投国内商店。
4. **升 targetSdk 35**（如果要投 Google Play，或商店有新要求）：需要改成 edge-to-edge 并处理
   `WindowInsets`，否则 Android 15 上内容会钻到状态栏下面。改法见 README 的「升级 targetSdk」。
5. **AAB**：Google Play 要 `.aab`，需要 bundletool（本机访问不了 GitHub release，
   可换镜像或让另一台机器产出）。国内商店只需要 APK，当前产物够用。
6. **上架材料**：见 `docs\上架清单.md`，其中软件著作权、版号、ICP 备案、隐私政策公网托管需要你本人办理。
7. **商店截图**：`docs\preview-phone.png`、`docs\preview-playing.png`、`docs\preview-ai-levels.png`、
   `docs\preview-about.png`、`docs\preview-victory.png` 已用 1.1.0 新界面重出（CDP 3x 截图，1179×2556），
   上架前建议再用真机各补几张 1080×1920 级别的。

## 复现命令（换机器照抄）

```powershell
# 1. 装 build-tools（只需一次；已有 F:\Android\android-sdk\build-tools\34.0.0 可跳过）
Invoke-WebRequest https://mirrors.cloud.tencent.com/AndroidSDK/build-tools_r34-windows.zip -OutFile build-tools.zip
Expand-Archive build-tools.zip -DestinationPath <SDK>\build-tools\_tmp
Move-Item <SDK>\build-tools\_tmp\android-14 <SDK>\build-tools\34.0.0

# 2. 构建（JDK 需含 javac）
cd F:\Online-Gobang-main\Online-Gobang-main\android
.\build.ps1

# 3. 不用设备的验证
.\test\run-smoke-test.ps1
```

## 交接给下一个 agent 时必须知道的三件事

1. 改网页代码 → 直接改仓库根的 `index.html / game.js / style.css / app.css`，然后重新 `build.ps1`；
   **不要**直接改 `android\app\src\main\assets\`，那是构建产物，每次会被覆盖。
   界面观感集中在 `app.css`（覆盖层，类型化变量在文件顶部 `:root`），改样式优先动它，别动 `style.css`。
2. 发布新版本只能**沿用同一个 keystore**（`signing\gobang-release.jks`），
   同时把 `AndroidManifest.xml` 的 `versionCode` +1，`versionName` 与 `game.js` 的 `APP_VERSION` 一起改
   （`build.ps1` 有断言，不一致会直接失败）。
3. 任何打包相关的坑优先怀疑「zip 条目名」和「字符集」，这两个已经各踩过一次；
   测界面时先记得「assets 是产物、Chrome 会缓存」这两件事。
4. 人机 AI 分三档：`AI_LEVELS` 里 `normal`/`hard` 配置相同，差异全在 `aiMove()` 是否走
   `haChooseMove`（困难引擎块被 BEGIN/END 标记包裹，`ai-engine-test.mjs` 靠这两个标记抠代码，
   **删标记或改块内顶层变量会让测试失效**）。残局模式固定走 `normal`，别改成 `hard`。

