# 安卓壳工程说明（重建 / 改配置 / 排障）

本目录把 `Online-Gobang-main` 的网页版封装成原生 Android APK。网页代码保持原样，
所有安卓侧的改动都在这里，构建不依赖 Gradle 和任何第三方库。

## 1. 一键构建

```powershell
cd F:\Online-Gobang-main\Online-Gobang-main\android
.\build.ps1
```

产物与校验信息：

- `build\gobang-release.apk` —— 已签名，可直接安装 / 上传商店
- `build\build-info.txt` —— 体积、SHA256、构建时间、工具链版本

**仓库里刻意不保留的东西**（都是构建产物，`build.ps1` 每次自动重建，删掉不影响任何源码）：

| 路径 | 说明 |
| --- | --- |
| `app\src\main\assets\www` | `build.ps1` 第 1 步从根目录 `app.css / index.html / game.js / style.css` 拷进来 |
| `app\src\main\assets\Resources` | 同上，从根目录 `Resources` 整目录拷贝（30 个文件，约 7.9 MB） |
| `build\ui`、`build\audit` | 截图 / 体检脚本自己生成的图，`node test\ui-shots.mjs`、`node test\layout-audit.mjs` 会重新出 |
| `build\payload.apk / aligned.apk / unsigned.apk / *.idsig`、`classes*`、`dex`、`gen`、`res.zip` | 打包中间产物 |

所以：**新拿到这份代码，第一件事是跑 `build.ps1`**，跑完 `assets\www` 与 `assets\Resources`
会自动出现，截图脚本也才有东西可访问。

前置条件（缺一不可）：

| 依赖 | 本机位置 | 说明 |
| --- | --- | --- |
| JDK（含 javac） | `C:\Program Files\Java\jdk-11` | 脚本会自动找 `JAVA_HOME` / `Program Files\Java\jdk-*` / Adoptium / JBR |
| `platforms\android-35\android.jar` | `F:\Android\android-sdk` | 编译用的 API 定义 |
| `build-tools\34.0.0`（aapt2/d8/zipalign/apksigner） | `F:\Android\android-sdk` | 腾讯镜像下的 `build-tools_r34-windows.zip` |

换 SDK 路径：`.\build.ps1 -SdkRoot "D:\Android\android-sdk"`。

## 2. 构建流程（出问题时按这个顺序查）

```
1 同步网页资源   index.html/game.js/style.css/app.css → assets\www\
                 Resources\                    → assets\Resources\
2 aapt2 compile  res\ → build\res.zip
3 aapt2 link     → build\unsigned.apk（生成 R.java，注意：不加 -A，assets 由第 6 步自己写）
4 javac          → build\classes\（-source/-target 8，bootclasspath=android.jar）
5 jar + d8       → build\dex\classes.dex
6 写 zip         assets\* + classes.dex 写入 APK（条目名强制正斜杠，含断言）
7 zipalign + apksigner 签名 → build\gobang-release.apk
```

脚本里的三道断言（不满足直接构建失败，别绕过）：

- 条目名含反斜杠（Windows 下的 `-A` 老坑）；
- 缺 `assets/www/app.css`；
- `game.js` 的 `APP_VERSION` 与 `AndroidManifest.xml` 的 `versionName` 不一致。

日常只改网页代码的话，跑一遍 `build.ps1` 就够了，30 秒内完成。

## 3. 常见改动怎么做

### 改应用名
`app\src\main\res\values\strings.xml` 里的 `app_name`。

### 改版本号（发布新版本必做）
两处必须同时改，否则 `build.ps1` 会因「版本号一致性」断言失败：

1. `app\src\main\AndroidManifest.xml`：`android:versionCode` **必须递增**（1→2），
   `android:versionName` 随便写（1.1.0 / 1.2.0）；
2. `game.js` 顶部的 `var APP_VERSION = '...'`（「关于」弹窗显示的就是它）。

版本号只增不减，否则商店和用户都装不上更新。

### 改界面外观
观感全部在仓库根的 `app.css`（阶段二新增的覆盖层，在 `style.css` 之后加载）。
顶部 `:root` 是整套设计变量（`--app-bg / --ink / --accent / --danger / --gold / --shadow-*`），
改配色只动这里；深色模式在同一文件末尾的 `@media (prefers-color-scheme: dark)` 里。
`style.css` 是网页版原样式，**不要改**，那是回退方案。
原生侧底色在 `res\values\colors.xml` 的 `brand_bg` 与 `res\values-night\colors.xml`（深色）。

### 改图标
`tools\make-icons.ps1` 里改颜色/画法后重新执行，会重画 mipmap 各档与 `docs\icon-512.png`；
也可以直接替换 `res\mipmap-*\ic_launcher.png` 与 `ic_launcher_foreground.png`（自适应图标前景）。

### 改包名（慎改，等于换一个 App）
1. `AndroidManifest.xml` 的 `package="..."`；
2. `app\src\main\java\com\dazhe\gobang\*.java` 的 `package` 声明与目录结构（目录要和包名一致）；
3. `AndroidManifest.xml` 里 `android:name="com.dazhe.gobang.MainActivity"`；
4. 重新构建后**必须换一套新 keystore**（或者你接受它是一个全新 App）。
包名一旦上架就不要再动。

### 联机服务器地址
默认空（联机入口保留但点了会提示未配置）。两种配置方式：

- **应用内**：联机对战弹窗底部「服务器地址：未设置（点此设置）」→ 原生对话框填写
  `ws://192.168.1.10:8081` 或 `wss://gobang.example.com`，保存后自动重载页面。
  存于 SharedPreferences（`gobang_settings/server_url`），卸载前一直有效。
- **内置默认值**：把 `MainActivity.getServerUrl()` 的默认返回值从 `""` 改成你的地址。

服务端就是仓库里的 `server.js`（`node server.js`，默认 8081，同端口既供页面又供 WebSocket）。
局域网测试用电脑内网 IP；要对外发布请上公网 + 域名 + wss 证书。

### 调整 WebView 行为
全部集中在 `MainActivity.configureWebView()`：缓存策略、缩放、混合内容、强制深色等。
本地资源服务的行为在 `LocalServer.java`（端口候选列表 `PORT_CANDIDATES`、MIME、Range、注入）。

## 4. 不用设备的验证

```powershell
# 资源服务的 17 项断言（路由/注入/Range/404/穿越拦截）
.\test\run-smoke-test.ps1

# 困难 AI 引擎单测（纯 Node，无需服务；战术 + 提前拦截 + 新旧引擎对打）
node .\test\ai-engine-test.mjs

# 手机视口逐屏截图 + 布局自检（需要先起静态服务，必须 Start-Process 脱离）
python -m http.server 8123 --bind 127.0.0.1 --directory app\src\main\assets
node .\test\ui-shots.mjs 8123 build\ui
```

> 截图前记得先 `build.ps1`：`app\src\main\assets\` 是构建产物，直接改网页源码不重新同步会截到旧版。

手机视口渲染检查（跑在 LocalServer 注入后的页面，能验证 JS 桥/服务器地址行/返回键钩子）：

```powershell
javac -encoding UTF-8 -d build\test-classes app\src\main\java\com\dazhe\gobang\LocalServer.java `
  (Get-ChildItem test\stub -Recurse -Filter *.java).FullName test\ServeForever.java
java -cp build\test-classes ServeForever app\src\main\assets 600 wss://example
# 另开一个 Chrome：
chrome --headless=new --remote-debugging-port=9222 --user-data-dir=C:\temp\cdp about:blank
node test\cdp-check.mjs 8765 build\phone.png
node test\cdp-play.mjs  8765 build\play.png
```

> `--user-data-dir` 不要放在 `build\` 下：Chrome 占用目录会让 `build.ps1` 删除 `build\` 失败。

真机验证（本机没有 adb，需要你在自己电脑上做）：

```bash
adb install -r android/build/gobang-release.apk
adb logcat -s GobangApp GobangLocalServer   # 看 WebView 控制台与本地服务日志
```

## 5. 已知坑（都已修，别再踩回去）

| 现象 | 原因 | 现状 |
| --- | --- | --- |
| 棋盘空白、所有图片 404 | Windows 下 `aapt2 link -A` 写出 `assets\Resources\board.png` 这类反斜杠条目，AssetManager 只认 `/` | 不再用 `-A`，改由 `build.ps1` 自己写 zip 并断言无反斜杠 |
| 页面中文乱码 | `new String(bytes)` 在中文 Windows 上按 GBK 解码，再按 UTF-8 写出 → 二次编码 | `LocalServer.injectShell` 已显式 `new String(html, "UTF-8")` |
| 应用升级后还是旧页面 | WebView 缓存了 `max-age` 资源 | 本地服务响应头统一 `Cache-Control: no-store` |
| 音效偶尔加载失败 | 固定 4 线程池，图片/音频并发排队 | 线程池加到 8（WebView 单主机最多 6 连接） |
| 截图看起来布局溢出 | Windows headless Chrome 窗口宽度被钳到最小 476，`--window-size=412` 会被裁 | 用 CDP `Emulation.setDeviceMetricsOverride` 做手机视口，别用 CLI 截图判断布局 |
| 改了 CSS/HTML 但截图完全没变 | ①`assets\` 是构建产物，没重新 `build.ps1`；②Chrome 复用了同 origin 的旧缓存 | 先构建；脚本里已加 `Network.setCacheDisabled({cacheDisabled:true})` |
| 点「残局 / 联机」只弹出「请先结束游戏」 | 对局中切模式被守卫拦住 | 自动化测试里先点「结束游戏」+ 确认 `confirmOk` 再点其它弹窗 |
| 真机上所有字都比设计大一截、棋盘被挤成小方块 | WebView 的文本自动放大（text autosizing）按屏幕密度把字号按 1.5~2 倍重排 | `MainActivity.configureWebView()` 里 `settings.setTextZoom(100)`；`app.css` 的 `html` 再加 `text-size-adjust: 100%` |
| 只有「本地对战」棋盘够宽，其它模式都窄 | 棋盘尺寸是 `min(容器宽, 容器高)`，多一条难度条 / 悔棋被挤到第二行都会让容器变矮 | `app.css` 的 `.ctrl-row { flex-wrap: nowrap }` + 组件瘦身；改动后用 `test/board-width-audit.mjs` 全模式量一遍 |
| 矮屏（<620dp 高）人机模式棋盘仍差一点宽度 | 难度条 + 三行按钮确实是硬占用 | 已加 `@media (max-height: 700px)` 兜底；320×568 这类 4.7 寸老机记作已知限制 |
| 手机横过来棋盘变成 115px 小方块 | 没锁方向，852×393 时容器高度只剩 123px | Manifest 已 `android:screenOrientation="portrait"`；`test/layout-audit.mjs` 里横屏一项只作浏览器回归参考 |
| 升级后战绩忽然清空 | localStorage 按 Origin 存，端口从 8765 漂到 8766 就等于换了个网站 | `MainActivity` 记住上次成功端口（`gobang_settings/local_http_port`），`LocalServer` 优先复用 |
| 切深浅色后边缘闪一条亮边 | `configChanges` 含 `uiMode`，Activity 不重建，原生 `bgColor` 还是旧值 | `onConfigurationChanged()` 里重读 `R.color.brand_bg` 并 `webView.setBackgroundColor` |

## 6. 升级 targetSdk（将来要投 Google Play 时）

Play 新包要求 targetSdk 35，而 35 在 Android 15 上强制 edge-to-edge：内容会顶到状态栏下。
改法（约 20 行）：

1. `AndroidManifest.xml` 的 `uses-sdk` 改成 `targetSdkVersion 35`；
2. `MainActivity.onCreate` 里对根 `FrameLayout` 加：
   ```java
   root.setOnApplyWindowInsetsListener((v, insets) -> {
       if (Build.VERSION.SDK_INT >= 30) {
           android.graphics.Insets bars = insets.getInsets(
               android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout());
           v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
       } else {
           v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
       }
       return insets;
   });
   ```
3. `build.ps1` 里 `--target-sdk-version 34` 改成 35；
4. 在 Android 15 设备/模拟器上确认：状态栏下面不压标题、键盘弹出不遮输入框（联机房间号输入）。

## 7. 移植这份工程到别的机器

1. 整个 `android\` 目录 + 仓库根的 `index.html / game.js / style.css / app.css / Resources\`；
2. `signing\gobang-release.jks` + `keystore-info.json` —— **这是 App 的身份，必须带走并备份**；
3. 装 JDK + Android SDK（`platforms\android-35` 与 `build-tools\34.0.0`），或改 `build.ps1` 的
   `-SdkRoot` / `-BuildToolsVersion` / `-Platform` 指向已有版本；
4. 跑 `.\build.ps1`，比对 `build\build-info.txt` 的 SHA256 是否与本机一致（一致则构建可复现）。
