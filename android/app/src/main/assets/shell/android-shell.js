/**
 * 原生壳注入脚本（只在 APK 内运行，浏览器版不会加载）
 * 作用：
 *  1. 在「联机对战」弹窗里加一行「服务器地址」，点击可调用原生对话框修改；
 *  2. 接管返回键：先关掉最上层弹窗，没有弹窗才走原生退出确认；
 *  3. 切回前台时恢复背景音乐；
 *  4. 禁用长按菜单、避免误选中文字。
 */
(function () {
    var bridge = (typeof window.AndroidApp !== 'undefined') ? window.AndroidApp : null;

    function serverUrl() {
        try {
            return (bridge && bridge.getServerUrl && bridge.getServerUrl()) || '';
        } catch (e) {
            return '';
        }
    }

    /* 展示给玩家看的地址：去掉 ws:// 前缀与默认的 :8081，只留 IP / 域名（非默认端口会保留） */
    function serverHost() {
        var u = serverUrl();
        if (!u) {
            return '';
        }
        var s = u.replace(/^wss?:\/\//i, '').replace(/\/+$/, '');
        return s.replace(/^(.+?):8081$/, '$1');
    }

    /* ---------- 服务器地址入口 ---------- */
    function attachServerRow() {
        var overlay = document.getElementById('roomOverlay');
        if (!overlay || document.getElementById('androidServerRow')) {
            return;
        }
        var note = overlay.querySelector('.room-note');
        if (!note) {
            return;
        }
        var host = serverHost();
        var row = document.createElement('div');
        row.id = 'androidServerRow';
        row.className = 'room-note';
        row.style.textDecoration = 'underline';
        row.style.cursor = 'pointer';
        row.textContent = host
            ? '服务器地址：' + host + '（端口默认 8081，点此修改）'
            : '服务器地址：未设置（点此填 IP）';
        row.addEventListener('click', function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            if (bridge && bridge.openServerSetting) {
                bridge.openServerSetting();
            } else {
                alert('只有安装包里才能设置服务器地址');
            }
        });
        note.parentNode.insertBefore(row, note.nextSibling);
    }

    /* ---------- 返回键：先关弹窗 ---------- */
    var CLOSERS = ['roomClose', 'popupClose', 'chatClose', 'puzzleClose',
        'recordCloseBtn', 'timeCancel', 'confirmCancel', 'backBtn'];

    window.AndroidBackPressed = function () {
        var overlays = document.querySelectorAll('.overlay');
        for (var i = overlays.length - 1; i >= 0; i--) {
            var ov = overlays[i];
            if (ov.classList.contains('hidden')) {
                continue;
            }
            for (var j = 0; j < CLOSERS.length; j++) {
                var btn = ov.querySelector('#' + CLOSERS[j]);
                if (btn) {
                    btn.click();
                    return true;
                }
            }
            ov.classList.add('hidden');
            return true;
        }
        return false;
    };

    /* ---------- 切回前台恢复音乐 ---------- */
    var wasPlayingBeforeHide = false;

    document.addEventListener('visibilitychange', function () {
        var bgm = document.getElementById('bgmAudio');
        if (!bgm) {
            return;
        }
        if (document.hidden) {
            wasPlayingBeforeHide = !bgm.paused;
        } else if (wasPlayingBeforeHide) {
            try {
                bgm.play();
            } catch (e) {
                /* 忽略 */
            }
        }
    });

    window.AndroidOnResume = function () {
        var bgm = document.getElementById('bgmAudio');
        if (wasPlayingBeforeHide && bgm && bgm.paused) {
            try {
                bgm.play();
            } catch (e) {
                /* 忽略 */
            }
        }
    };

    /* ---------- 交互细节 ---------- */
    document.addEventListener('contextmenu', function (e) {
        e.preventDefault();
    });

    document.addEventListener('click', function (e) {
        var target = e.target;
        if (target && target.id === 'onlineModeBtn' && !serverUrl()) {
            setTimeout(function () {
                if (bridge && bridge.toast) {
                    bridge.toast('还没设置联机服务器，可在弹窗底部「服务器地址」里填电脑的 IP');
                }
            }, 350);
        }
    }, true);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', attachServerRow);
    } else {
        attachServerRow();
    }
})();
