/**
 * 验证 android-shell.js 里的 serverHost()：这是玩家在联机弹窗里看到的地址文案，
 * 必须只显示 IP（默认端口藏掉），否则「只填 IP」的需求只做了一半。
 * 做法：从真实文件里抠出 serverUrl/serverHost 两个函数，用假 bridge 跑断言。
 * 用法：node android\test\shell-host-test.mjs
 */
import fs from 'fs';
import path from 'path';

const file = path.resolve('app/src/main/assets/shell/android-shell.js');
const src = fs.readFileSync(file, 'utf8');

function pick(name) {
    const start = src.indexOf('function ' + name + '(');
    if (start < 0) throw new Error('找不到函数 ' + name);
    let depth = 0;
    let i = src.indexOf('{', start);
    const from = i;
    for (; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') {
            depth--;
            if (depth === 0) return src.slice(start, i + 1);
        }
    }
    throw new Error('函数 ' + name + ' 括号不平衡');
}

const code = pick('serverUrl') + '\n' + pick('serverHost');
const makeHost = (url) => {
    const bridge = { getServerUrl: () => url };
    // eslint-disable-next-line no-new-func
    return new Function('bridge', code + '\nreturn serverHost();')(bridge);
};

const cases = [
    ['ws://192.168.1.10:8081', '192.168.1.10', '默认端口要藏掉'],
    ['ws://192.168.1.10:9000', '192.168.1.10:9000', '非默认端口要保留'],
    ['wss://game.example.com', 'game.example.com', '域名原样'],
    ['ws://192.168.1.10:8081/', '192.168.1.10', '尾斜杠要吃掉'],
    ['ws://[fe80::1]:8081', '[fe80::1]', 'IPv6 方括号保留'],
    ['', '', '未设置时为空'],
    [null, '', 'null 不能炸'],
    ['ws://LOCALHOST:8081', 'LOCALHOST', '大小写协议前缀也要剥掉'],
];

let fail = 0;
for (const [input, expect, note] of cases) {
    const got = makeHost(input);
    if (got === expect) {
        console.log(`  ✓ ${JSON.stringify(input)} → ${JSON.stringify(got)}  (${note})`);
    } else {
        fail++;
        console.log(`  ✗ ${JSON.stringify(input)} 期望 ${JSON.stringify(expect)} 实际 ${JSON.stringify(got)}  (${note})`);
    }
}
console.log(fail ? `\n${fail} 条失败` : `\n全部 ${cases.length} 条通过`);
process.exit(fail ? 1 : 0);
