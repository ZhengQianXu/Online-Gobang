package com.dazhe.gobang;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;

/**
 * 五子棋原生壳：本地回环 HTTP 服务 + WebView。
 * 页面代码与浏览器版完全一致（index.html / game.js / style.css / Resources），
 * 只额外注入一个 android-shell.js 负责「服务器地址设置」和返回键行为。
 */
public class MainActivity extends Activity {

    private static final String TAG = "GobangApp";
    private static final String PREFS_NAME = "gobang_settings";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_PRIVACY_ACCEPTED = "privacy_accepted";
    private static final String KEY_PORT = "local_http_port";

    /** 应用主背景色，取自 brand_bg（有 values-night 变体，随系统深浅色切换） */
    private int bgColor;

    private WebView webView;
    private LocalServer server;
    private String baseUrl;
    private boolean activityResumed = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // 棋盘类游戏常驻前台，避免对局中息屏
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        // 与网页皮肤同源的底色（values/values-night 各一套，系统深色时同页面的深色皮肤一致）
        bgColor = getResources().getColor(R.color.brand_bg);

        server = new LocalServer(getAssets(),
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getInt(KEY_PORT, 0));
        server.setWsUrl(getServerUrl());
        if (!server.start()) {
            Toast.makeText(this, "初始化失败：本地资源服务无法启动", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        // 记住这次用的端口：战绩存在 localStorage 里，Origin 一变就等于换了个网站
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
                .putInt(KEY_PORT, server.getPort()).apply();
        baseUrl = "http://127.0.0.1:" + server.getPort() + "/www/index.html";

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(bgColor);

        webView = new WebView(this);
        configureWebView(webView);
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);
        webView.loadUrl(baseUrl);
        ensurePrivacyConsent();
    }

    /**
     * 首启隐私政策同意弹窗。
     * 国内应用商店（工信部 164 号文要求）必须做到「同意前不采集、不同意可退出」，
     * 本应用本来就不采集任何个人信息，这里只做合规声明与留痕。
     */
    private void ensurePrivacyConsent() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (prefs.getBoolean(KEY_PRIVACY_ACCEPTED, false)) {
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("隐私政策")
                .setMessage("欢迎使用「五子棋-这谁绷得住」。\n\n"
                        + "• 本应用不收集、不上传任何个人信息，无账号、无广告、无第三方统计 SDK；\n"
                        + "• 仅申请「网络访问」权限，用于联机对战；\n"
                        + "• 战绩与设置只保存在你手机本地，卸载即清除。\n\n"
                        + "点击「同意并继续」表示你已阅读并同意《隐私政策》。")
                .setPositiveButton("同意并继续", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        prefs.edit().putBoolean(KEY_PRIVACY_ACCEPTED, true).apply();
                    }
                })
                .setNeutralButton("查看完整政策", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        showPrivacyPolicy();
                    }
                })
                .setNegativeButton("不同意并退出", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        finish();
                    }
                })
                .setCancelable(false)
                .show();
    }

    /** 展示 assets/legal/privacy-policy.txt 全文（可滚动） */
    private void showPrivacyPolicy() {
        String text;
        try {
            java.io.InputStream is = getAssets().open("legal/privacy-policy.txt");
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
            }
            is.close();
            text = new String(bos.toByteArray(), "UTF-8");
        } catch (Exception e) {
            text = "隐私政策读取失败：" + e.getMessage();
        }

        android.widget.TextView tv = new android.widget.TextView(this);
        tv.setText(text);
        tv.setTextSize(13);
        int pad = (int) (getResources().getDisplayMetrics().density * 16);
        tv.setPadding(pad, pad, pad, pad);
        tv.setTextIsSelectable(true);

        android.widget.ScrollView sv = new android.widget.ScrollView(this);
        sv.addView(tv);

        new AlertDialog.Builder(this)
                .setTitle("隐私政策全文")
                .setView(sv)
                .setPositiveButton("我已阅读", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        // 读完再回到同意弹窗（已同意过则直接不再弹）
                        ensurePrivacyConsent();
                    }
                })
                .setCancelable(true)
                .show();
    }

    private void configureWebView(WebView view) {
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        // 关掉 WebView 的「文本自动放大」：默认会按屏幕密度把字号按 1.5~2 倍重排，
        // 结果真机上每一行都比设计尺寸高得多，棋盘被纵向挤成小方块（CSS 里按 px 写的都没用）
        settings.setTextZoom(100);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            // 联机服务器可能是明文 ws://（局域网自建），不因混合内容被拦
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // 保留页面本身的配色，避免系统深色模式强制反色
            settings.setForceDark(WebSettings.FORCE_DARK_OFF);
        }
        if (Build.VERSION.SDK_INT >= 33) {
            settings.setAlgorithmicDarkeningAllowed(false);
        }

        view.setBackgroundColor(bgColor);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.setScrollBarStyle(View.SCROLLBARS_INSIDE_OVERLAY);
        view.addJavascriptInterface(new JSBridge(), "AndroidApp");

        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                return handleExternalUrl(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                return handleExternalUrl(request.getUrl().toString());
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                Log.i(TAG, "page finished: " + url);
            }
        });

        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage msg) {
                Log.i(TAG, "[h5] " + msg.message() + " @" + msg.sourceId() + ":" + msg.lineNumber());
                return true;
            }
        });
    }

    /** 只允许访问本地壳页面；外部链接交给系统浏览器 */
    private boolean handleExternalUrl(String url) {
        if (url == null) {
            return true;
        }
        if (url.startsWith("http://127.0.0.1:") || url.startsWith("https://127.0.0.1:")) {
            return false;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception e) {
            Toast.makeText(this, "无法打开链接", Toast.LENGTH_SHORT).show();
        }
        return true;
    }

    // ------------------------------------------------------------ 服务器地址

    private String getServerUrl() {
        return getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getString(KEY_SERVER_URL, "");
    }

    // ===== URL NORMALIZE BEGIN =====
    /**
     * 玩家只需要填 IP / 域名，前缀与端口由这里补齐：
     *   192.168.1.10            → ws://192.168.1.10:8081
     *   192.168.1.10:9000       → ws://192.168.1.10:9000
     *   http://1.2.3.4          → ws://1.2.3.4:8081
     *   https://game.example.com→ wss://game.example.com:8081
     *   wss://game.example.com  → 原样保留（显式写了协议就不动）
     */
    static String normalizeWsUrl(String raw) {
        String s = raw == null ? "" : raw.trim();
        if (s.isEmpty()) {
            return "";
        }
        while (s.endsWith("/")) {
            s = s.substring(0, s.length() - 1);
        }
        if (s.isEmpty()) {
            return "";
        }
        boolean explicitScheme = false;
        String scheme = "ws://";
        if (s.startsWith("wss://")) {
            scheme = "wss://";
            s = s.substring(6);
            explicitScheme = true;
        } else if (s.startsWith("ws://")) {
            s = s.substring(5);
            explicitScheme = true;
        } else if (s.startsWith("https://")) {
            scheme = "wss://";
            s = s.substring(8);
            explicitScheme = true;
        } else if (s.startsWith("http://")) {
            s = s.substring(7);
            explicitScheme = true;
        }
        String hostPart = s;
        String path = "";
        int slash = s.indexOf('/');
        if (slash >= 0) {
            hostPart = s.substring(0, slash);
            path = s.substring(slash);
        }
        if (hostPart.isEmpty()) {
            return "";
        }
        boolean hasPort = false;
        int colon = hostPart.lastIndexOf(':');
        if (colon > 0) {
            String port = hostPart.substring(colon + 1);
            if (port.matches("\\d{1,5}")) {
                hasPort = true;
            }
        }
        // 没有显式协议时，缺省端口统一补 8081；写了 protocol 的完整地址不擅自改端口
        if (!hasPort && !explicitScheme) {
            hostPart = hostPart + ":8081";
        }
        return scheme + hostPart + path;
    }

    /** 给输入框用的「玩家视角」地址：去掉协议前缀与默认端口 */
    static String displayHost(String url) {
        String s = url == null ? "" : url.trim();
        if (s.isEmpty()) {
            return "";
        }
        if (s.startsWith("wss://")) {
            s = s.substring(6);
        } else if (s.startsWith("ws://")) {
            s = s.substring(5);
        }
        if (s.endsWith(":8081")) {
            s = s.substring(0, s.length() - 5);
        }
        while (s.endsWith("/")) {
            s = s.substring(0, s.length() - 1);
        }
        return s;
    }
    // ===== URL NORMALIZE END =====

    private void saveServerUrl(String raw) {
        String url = normalizeWsUrl(raw);
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit().putString(KEY_SERVER_URL, url).apply();
        server.setWsUrl(url);
    }

    private void reloadPage() {
        if (webView == null) {
            return;
        }
        // 带上时间戳绕过 index.html 的缓存，Origin 不变（localStorage 里的战绩不会丢）
        webView.loadUrl(baseUrl + "?_r=" + System.currentTimeMillis());
    }

    private void showServerDialog() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        final EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setSingleLine(true);
        input.setText(displayHost(prefs.getString(KEY_SERVER_URL, "")));
        input.setHint("192.168.1.10");
        int pad = (int) (getResources().getDisplayMetrics().density * 16);
        input.setPadding(pad, pad, pad, pad);

        new AlertDialog.Builder(this)
                .setTitle("联机服务器地址")
                .setMessage("只填 IP 或域名即可，例如 192.168.1.10（端口默认 8081，协议会自动补 ws://）。"
                        + "留空则联机模式不可用，其余模式离线可玩。")
                .setView(input)
                .setPositiveButton("保存并重载", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        saveServerUrl(input.getText().toString());
                        String saved = getServerUrl();
                        Toast.makeText(MainActivity.this,
                                saved.isEmpty() ? "已清空服务器地址" : "已保存：" + saved,
                                Toast.LENGTH_SHORT).show();
                        reloadPage();
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    // ------------------------------------------------------------ 生命周期

    @Override
    protected void onResume() {
        super.onResume();
        activityResumed = true;
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
            webView.evaluateJavascript("window.AndroidOnResume&&window.AndroidOnResume()", null);
        }
    }

    @Override
    protected void onPause() {
        activityResumed = false;
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    /**
     * 应用运行中切换系统深浅色（或插拔分屏）时，Activity 不会重建，
     * 这里把原生窗口底色重新取一遍，避免页面已经变深、背后还是浅色。
     * 页面自己的配色由 app.css 的 prefers-color-scheme 媒体查询更新。
     */
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        bgColor = getResources().getColor(R.color.brand_bg);
        if (webView != null) {
            webView.setBackgroundColor(bgColor);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "(window.AndroidBackPressed && window.AndroidBackPressed()) === true",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if ("true".equals(value)) {
                            return;
                        }
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                confirmExit();
                            }
                        });
                    }
                });
    }

    private void confirmExit() {
        if (isFinishing()) {
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("退出游戏")
                .setMessage("确定退出「五子棋-这谁绷得住」吗？进行中的对局不会保存。")
                .setPositiveButton("退出", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        finish();
                    }
                })
                .setNegativeButton("继续游戏", null)
                .show();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.loadUrl("about:blank");
            webView.removeJavascriptInterface("AndroidApp");
            webView.destroy();
            webView = null;
        }
        if (server != null) {
            server.stop();
            server = null;
        }
        super.onDestroy();
    }

    /** 暴露给 android-shell.js 的原生能力 */
    private class JSBridge {

        @JavascriptInterface
        public String getServerUrl() {
            return MainActivity.this.getServerUrl();
        }

        @JavascriptInterface
        public void setServerUrl(String url) {
            saveServerUrl(url);
        }

        @JavascriptInterface
        public void openServerSetting() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    showServerDialog();
                }
            });
        }

        @JavascriptInterface
        public void toast(final String message) {
            if (message == null) {
                return;
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void reload() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    reloadPage();
                }
            });
        }

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    MainActivity.this.finish();
                }
            });
        }

        @JavascriptInterface
        public String versionName() {
            return "1.0.0";
        }

        @JavascriptInterface
        public boolean isResumed() {
            return activityResumed;
        }
    }
}
