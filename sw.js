/*
 * 离线缓存（只在 https 下生效，局域网 http 与安卓壳里不会注册）
 * 策略：网络优先，失败回落到缓存 —— 这样网页更新后立刻生效，不会出现「改了代码手机上还是旧版」。
 * 想强制刷新缓存时，把 CACHE 名字里的版本号 +1 即可。
 */
var CACHE = 'gobang-v1.2.2-1';
var CORE = [
    './',
    './index.html',
    './style.css',
    './app.css',
    './game.js',
    './manifest.webmanifest',
    './icons/icon-192.png',
    './icons/icon-512.png'
];

self.addEventListener('install', function (e) {
    e.waitUntil(
        caches.open(CACHE).then(function (c) {
            return c.addAll(CORE);
        }).then(function () {
            return self.skipWaiting();
        }).catch(function () {})
    );
});

self.addEventListener('activate', function (e) {
    e.waitUntil(
        caches.keys().then(function (keys) {
            return Promise.all(keys.map(function (k) {
                if (k !== CACHE) { return caches.delete(k); }
                return null;
            }));
        }).then(function () {
            return self.clients.claim();
        })
    );
});

self.addEventListener('fetch', function (e) {
    var req = e.request;
    if (req.method !== 'GET') { return; }
    var url = new URL(req.url);
    if (url.origin !== self.location.origin) { return; }   // 联机 WS / 其他域一律不碰
    if (req.headers.get('range')) { return; }              // Range 请求（音频拖动）交给网络

    e.respondWith(
        fetch(req).then(function (res) {
            if (res && res.status === 200 && res.type === 'basic') {
                var copy = res.clone();
                caches.open(CACHE).then(function (c) { c.put(req, copy); });
            }
            return res;
        }).catch(function () {
            return caches.match(req).then(function (hit) {
                return hit || caches.match('./index.html');
            });
        })
    );
});
