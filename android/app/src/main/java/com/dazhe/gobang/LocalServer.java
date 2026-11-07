package com.dazhe.gobang;

import android.content.res.AssetManager;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 在 127.0.0.1 上起一个极简 HTTP 服务，把 APK 内的 assets 暴露给 WebView。
 *
 * 为什么要这么做（而不是 file:// 直接加载）：
 * 1. file:// 页面里 fetch() 会被 CORS 拦死，game.js 里音效预加载用的就是 fetch；
 * 2. http:// 源能让 localStorage（战绩）稳定持久，file:// 源不可靠；
 * 3. 端口固定，Origin 稳定，localStorage 不会因为每次启动端口变化而丢失。
 *
 * 只监听回环地址，局域网内其它设备无法访问，不额外开放攻击面。
 */
public final class LocalServer {

    private static final String TAG = "GobangLocalServer";

    /** 端口候选：优先固定端口，保证 localStorage 的 Origin 稳定 */
    private static final int[] PORT_CANDIDATES = {8765, 8766, 8767, 8768, 8769, 8770};

    private final AssetManager assets;
    private final int preferredPort;
    /** WebView 同一主机最多开 6 个连接，这里留出余量，避免音效/图片并发时排队超时 */
    private final ExecutorService pool = Executors.newFixedThreadPool(8);

    private ServerSocket serverSocket;
    private int port = -1;

    /** 由 MainActivity 注入的联机服务器地址，写进 index.html 的 window.GOBANG_WS_URL */
    private volatile String wsUrl = "";

    public LocalServer(AssetManager assets) {
        this(assets, 0);
    }

    /**
     * @param preferredPort 上次成功启动的端口（0 表示没有）。优先复用它，
     *                      因为 localStorage（战绩）是按 Origin 存的，端口一换就等于换了个网站。
     */
    public LocalServer(AssetManager assets, int preferredPort) {
        this.assets = assets;
        this.preferredPort = preferredPort;
    }

    public void setWsUrl(String url) {
        this.wsUrl = (url == null) ? "" : url;
    }

    public int getPort() {
        return port;
    }

    public boolean start() {
        int[] order = new int[PORT_CANDIDATES.length + 1];
        int n = 0;
        if (preferredPort > 0 && preferredPort != 8765) {
            order[n++] = preferredPort;
        }
        for (int candidate : PORT_CANDIDATES) {
            if (candidate != preferredPort) {
                order[n++] = candidate;
            }
        }
        for (int i = 0; i < n; i++) {
            int candidate = order[i];
            try {
                serverSocket = new ServerSocket(candidate, 24, InetAddress.getByName("127.0.0.1"));
                port = candidate;
                break;
            } catch (IOException e) {
                Log.w(TAG, "port " + candidate + " unavailable: " + e.getMessage());
            }
        }
        if (serverSocket == null) {
            Log.e(TAG, "no free loopback port");
            return false;
        }
        Thread accept = new Thread(new Runnable() {
            @Override
            public void run() {
                acceptLoop();
            }
        }, "local-server-accept");
        accept.setDaemon(true);
        accept.start();
        Log.i(TAG, "local server listening on 127.0.0.1:" + port);
        return true;
    }

    public void stop() {
        try {
            if (serverSocket != null) {
                serverSocket.close();
            }
        } catch (IOException ignored) {
            // 关闭阶段忽略
        }
        pool.shutdownNow();
    }

    // ---------------------------------------------------------------- internals

    private void acceptLoop() {
        while (true) {
            Socket socket = null;
            try {
                socket = serverSocket.accept();
            } catch (IOException e) {
                if (serverSocket == null || serverSocket.isClosed()) {
                    return;
                }
                continue;
            }
            final Socket s = socket;
            try {
                pool.execute(new Runnable() {
                    @Override
                    public void run() {
                        handle(s);
                    }
                });
            } catch (RuntimeException e) {
                closeQuietly(s);
            }
        }
    }

    private void handle(Socket socket) {
        try {
            socket.setSoTimeout(15000);
            InputStream in = socket.getInputStream();
            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) {
                closeQuietly(socket);
                return;
            }

            String rangeHeader = null;
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) {
                    String name = line.substring(0, colon).trim();
                    if ("range".equalsIgnoreCase(name)) {
                        rangeHeader = line.substring(colon + 1).trim();
                    }
                }
            }

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                closeQuietly(socket);
                return;
            }
            String method = parts[0];
            String rawPath = parts[1];

            int q = rawPath.indexOf('?');
            if (q >= 0) {
                rawPath = rawPath.substring(0, q);
            }
            String path = URLDecoder.decode(rawPath, "UTF-8");
            if (path.contains("..") || path.indexOf('\\') >= 0) {
                writeError(socket, 400, "Bad Request");
                return;
            }
            if (path.equals("/")) {
                path = "/www/index.html";
            }
            String relPath = path.startsWith("/") ? path.substring(1) : path;

            byte[] body;
            try {
                body = readAsset(relPath);
            } catch (IOException e) {
                writeError(socket, 404, "Not Found");
                return;
            }

            if ("www/index.html".equals(relPath)) {
                body = injectShell(body);
            }

            boolean head = "HEAD".equalsIgnoreCase(method);
            int total = body.length;
            int start = 0;
            int end = total - 1;
            boolean partial = false;

            if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
                String spec = rangeHeader.substring(6).trim();
                int dash = spec.indexOf('-');
                if (dash >= 0) {
                    try {
                        String s = spec.substring(0, dash).trim();
                        String e = spec.substring(dash + 1).trim();
                        if (!s.isEmpty()) {
                            start = Integer.parseInt(s);
                            if (!e.isEmpty()) {
                                end = Integer.parseInt(e);
                            }
                            partial = start >= 0 && start < total;
                        }
                        if (start >= total) {
                            partial = false;
                        }
                        if (partial) {
                            if (end >= total) {
                                end = total - 1;
                            }
                        }
                    } catch (NumberFormatException ignored) {
                        partial = false;
                        start = 0;
                        end = total - 1;
                    }
                }
            }

            StringBuilder sb = new StringBuilder();
            if (partial) {
                sb.append("HTTP/1.1 206 Partial Content\r\n");
            } else {
                sb.append("HTTP/1.1 200 OK\r\n");
            }
            sb.append("Content-Type: ").append(mimeOf(relPath)).append("\r\n");
            sb.append("Accept-Ranges: bytes\r\n");
            sb.append("Content-Length: ").append(partial ? (end - start + 1) : total).append("\r\n");
            if (partial) {
                sb.append("Content-Range: bytes ").append(start).append('-').append(end)
                        .append('/').append(total).append("\r\n");
            }
            // 全部禁止缓存：应用升级后如果沿用旧缓存，用户会继续看到上一个版本的页面/脚本。
            // 资源都在本机回环，重读几 MB 的代价远小于「更新了却像没更新」的排查成本。
            sb.append("Cache-Control: no-store\r\n");
            sb.append("Connection: close\r\n\r\n");

            OutputStream out = socket.getOutputStream();
            out.write(sb.toString().getBytes("UTF-8"));
            if (!head) {
                if (partial) {
                    out.write(body, start, end - start + 1);
                } else {
                    out.write(body);
                }
            }
            out.flush();
        } catch (Exception e) {
            Log.w(TAG, "request failed: " + e);
        } finally {
            closeQuietly(socket);
        }
    }

    private byte[] readAsset(String relPath) throws IOException {
        InputStream is = assets.open(relPath);
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream(Math.max(1024, is.available()));
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
            }
            return bos.toByteArray();
        } finally {
            try {
                is.close();
            } catch (IOException ignored) {
                // ignore
            }
        }
    }

    /** 把联机地址与原生壳脚本插进原始 index.html，原文件不改动 */
    private byte[] injectShell(byte[] html) {
        String source;
        try {
            // 必须显式指定 UTF-8：new String(bytes) 用的是平台默认字符集，
            // 在中文 Windows / 部分 JVM 上是 GBK，会把页面中文二次编码成乱码
            source = new String(html, "UTF-8");
        } catch (IOException e) {
            return html;
        }
        String url = wsUrl == null ? "" : wsUrl;
        url = url.replace("\\", "\\\\").replace("'", "\\'").replace("</", "<\\/");

        String headInject = "<script>window.GOBANG_APP=true;window.GOBANG_WS_URL='" + url + "';</script>";
        String bodyInject = "<script src=\"/shell/android-shell.js\"></script>";

        String result = source;
        if (result.contains("</head>")) {
            result = result.replace("</head>", headInject + "\n</head>");
        } else {
            result = headInject + result;
        }
        if (result.contains("</body>")) {
            result = result.replace("</body>", bodyInject + "\n</body>");
        } else {
            result = result + bodyInject;
        }
        try {
            return result.getBytes("UTF-8");
        } catch (IOException e) {
            return html;
        }
    }

    private static String mimeOf(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html") || lower.endsWith(".htm")) {
            return "text/html; charset=utf-8";
        }
        if (lower.endsWith(".css")) {
            return "text/css; charset=utf-8";
        }
        if (lower.endsWith(".js")) {
            return "application/javascript; charset=utf-8";
        }
        if (lower.endsWith(".json")) {
            return "application/json; charset=utf-8";
        }
        if (lower.endsWith(".png")) {
            return "image/png";
        }
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
            return "image/jpeg";
        }
        if (lower.endsWith(".webp")) {
            return "image/webp";
        }
        if (lower.endsWith(".svg")) {
            return "image/svg+xml";
        }
        if (lower.endsWith(".mp3")) {
            return "audio/mpeg";
        }
        if (lower.endsWith(".wav")) {
            return "audio/wav";
        }
        if (lower.endsWith(".ogg")) {
            return "audio/ogg";
        }
        if (lower.endsWith(".woff2")) {
            return "font/woff2";
        }
        if (lower.endsWith(".ttf")) {
            return "font/ttf";
        }
        return "application/octet-stream";
    }

    private static void writeError(Socket socket, int code, String text) {
        try {
            String body = text;
            OutputStream out = socket.getOutputStream();
            out.write(("HTTP/1.1 " + code + " " + text + "\r\n"
                    + "Content-Type: text/plain; charset=utf-8\r\n"
                    + "Content-Length: " + body.length() + "\r\n"
                    + "Connection: close\r\n\r\n" + body).getBytes("UTF-8"));
            out.flush();
        } catch (IOException ignored) {
            // ignore
        } finally {
            closeQuietly(socket);
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') {
                break;
            }
            if (c != '\r') {
                bos.write(c);
            }
        }
        if (c == -1 && bos.size() == 0) {
            return null;
        }
        return new String(bos.toByteArray(), "UTF-8");
    }

    private static void closeQuietly(Socket socket) {
        try {
            socket.close();
        } catch (IOException ignored) {
            // ignore
        }
    }
}
