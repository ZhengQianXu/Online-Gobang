import android.content.res.AssetManager;

import com.dazhe.gobang.LocalServer;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * 桌面 JVM 冒烟测试：不需要 Android 设备/模拟器，直接验证 LocalServer 的
 * 端口选择、资源路由、index.html 注入、Range 请求、路径穿越拦截、404 处理。
 *
 * 运行： javac（见 test\run-smoke-test.ps1）后
 *        java -cp build\test-classes LocalServerSmokeTest <assets目录> [ws地址]
 */
public class LocalServerSmokeTest {

    private static int passed = 0;
    private static int failed = 0;

    public static void main(String[] args) throws Exception {
        File assets = new File(args[0]);
        String wsUrl = args.length > 1 ? args[1] : "wss://gobang.example.com/ws";
        if (!assets.isDirectory()) {
            throw new IllegalArgumentException("assets 目录不存在: " + assets.getAbsolutePath());
        }

        LocalServer server = new LocalServer(new AssetManager(assets));
        server.setWsUrl(wsUrl);
        if (!server.start()) {
            throw new IllegalStateException("本地服务启动失败");
        }
        int port = server.getPort();
        System.out.println("port=" + port);

        // 1) 首页：200 + 注入配置脚本 + 注入壳脚本
        Response index = get(port, "/www/index.html", null);
        check("首页 200", index.code == 200);
        check("Content-Type html", index.contentType.contains("text/html"));
        check("注入 GOBANG_WS_URL", index.body.contains("window.GOBANG_WS_URL='" + wsUrl + "'"));
        check("注入 GOBANG_APP", index.body.contains("window.GOBANG_APP=true"));
        check("注入 android-shell.js", index.body.contains("/shell/android-shell.js"));
        check("原始 game.js 引用仍在", index.body.contains("src=\"game.js\""));

        // 2) CSS / JS
        Response css = get(port, "/www/style.css", null);
        check("style.css 200", css.code == 200 && css.contentType.contains("text/css"));
        Response js = get(port, "/www/game.js", null);
        check("game.js 200", js.code == 200 && js.contentType.contains("javascript"));

        // 3) 页面里 ../Resources/... 解析后落到 /Resources/...
        Response png = get(port, "/Resources/chess/black_de.png", null);
        check("棋盘棋子图 200", png.code == 200 && png.contentType.equals("image/png"));
        check("棋子图大小 > 50KB", png.bytes.length > 50000);

        Response bgm = get(port, "/Resources/music/bgm.mp3", null);
        check("bgm 200 + audio/mpeg", bgm.code == 200 && bgm.contentType.equals("audio/mpeg"));

        // 4) Range 请求（音频拖动/流式播放）
        Response partial = get(port, "/Resources/music/bgm.mp3", "bytes=0-1023");
        check("Range 返回 206", partial.code == 206);
        check("Range 长度 1024", partial.bytes.length == 1024);
        check("Content-Range 头正确",
                partial.contentRange != null && partial.contentRange.startsWith("bytes 0-1023/"));

        // 5) 壳脚本可访问
        Response shell = get(port, "/shell/android-shell.js", null);
        check("shell 脚本 200", shell.code == 200 && shell.body.contains("AndroidBackPressed"));

        // 6) 404 与路径穿越
        Response missing = get(port, "/nope/none.png", null);
        check("不存在的资源 404", missing.code == 404);
        Response traverse = get(port, "/../AndroidManifest.xml", null);
        check("路径穿越被拦截", traverse.code == 400 || traverse.code == 404);

        server.stop();

        System.out.println("----------------------------------------");
        System.out.println("通过 " + passed + " 项，失败 " + failed + " 项");
        if (failed > 0) {
            System.exit(1);
        }
    }

    private static void check(String name, boolean ok) {
        if (ok) {
            passed++;
            System.out.println("  [PASS] " + name);
        } else {
            failed++;
            System.out.println("  [FAIL] " + name);
        }
    }

    private static Response get(int port, String path, String rangeHeader) throws Exception {
        URL url = new URL("http://127.0.0.1:" + port + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(5000);
        conn.setReadTimeout(15000);
        if (rangeHeader != null) {
            conn.setRequestProperty("Range", rangeHeader);
        }
        Response r = new Response();
        r.code = conn.getResponseCode();
        r.contentType = conn.getContentType() == null ? "" : conn.getContentType();
        r.contentRange = conn.getHeaderField("Content-Range");
        InputStream in = r.code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        r.bytes = readAll(in);
        r.body = new String(r.bytes, "UTF-8");
        conn.disconnect();
        return r;
    }

    private static byte[] readAll(InputStream in) throws Exception {
        if (in == null) {
            return new byte[0];
        }
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) {
            bos.write(buf, 0, n);
        }
        in.close();
        return bos.toByteArray();
    }

    private static class Response {
        int code;
        String contentType;
        String contentRange;
        byte[] bytes;
        String body;
    }
}
