import android.content.res.AssetManager;

import com.dazhe.gobang.LocalServer;

import java.io.File;

/**
 * 让本地资源服务在桌面常驻指定秒数，便于用浏览器/摄像头验证页面渲染。
 * 用法： java -cp build\test-classes ServeForever <assets目录> <秒数> [ws地址]
 */
public class ServeForever {
    public static void main(String[] args) throws Exception {
        File assets = new File(args[0]);
        int seconds = args.length > 1 ? Integer.parseInt(args[1]) : 30;
        String ws = args.length > 2 ? args[2] : "wss://gobang.example.com/ws";
        LocalServer server = new LocalServer(new AssetManager(assets));
        server.setWsUrl(ws);
        if (!server.start()) {
            throw new IllegalStateException("start failed");
        }
        System.out.println("URL=http://127.0.0.1:" + server.getPort() + "/www/index.html");
        System.out.flush();
        Thread.sleep(seconds * 1000L);
        server.stop();
    }
}
