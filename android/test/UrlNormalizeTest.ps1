# 服务器地址规范化测试：只填 IP 时自动补 ws:// 与 :8081
#
# 做法和 ai-engine-test 一致：按 BEGIN/END 标记从 MainActivity.java 里抠出真实代码，
# 用 javac 编译成独立类再断言，保证测的就是打包进 APK 的那份实现。
#
# 用法：pwsh -NoProfile -File .\test\UrlNormalizeTest.ps1

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$java = Join-Path $root 'app\src\main\java\com\dazhe\gobang\MainActivity.java'
$jdk = 'C:\Program Files\Java\jdk-11'

if (-not (Test-Path -LiteralPath $java)) { throw "找不到 $java" }
if (-not (Test-Path -LiteralPath (Join-Path $jdk 'bin\javac.exe'))) { throw "找不到 JDK: $jdk" }

$src = [IO.File]::ReadAllText($java, [Text.Encoding]::UTF8)
$src = $src -replace "`r`n", "`n"
$start = $src.IndexOf('// ===== URL NORMALIZE BEGIN =====')
$end = $src.IndexOf('// ===== URL NORMALIZE END =====')
if ($start -lt 0 -or $end -lt $start) { throw 'MainActivity.java 里找不到 URL NORMALIZE 标记' }
$body = $src.Substring($start, $end - $start + '// ===== URL NORMALIZE END ====='.Length)

$work = Join-Path $root 'build\url-test'
if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
New-Item -ItemType Directory -Force -Path $work | Out-Null

$testJava = @"
public class UrlNormTest {
    $body

    static int pass = 0;
    static int fail = 0;

    static void eq(String label, String got, String want) {
        if (want.equals(got)) {
            pass++;
            System.out.println("  PASS " + label + " -> " + got);
        } else {
            fail++;
            System.out.println("  FAIL " + label + " -> got[" + got + "] want[" + want + "]");
        }
    }

    static void reject(String label, String in) {
        if (normalizeWsUrl(in).equals("")) {
            pass++;
            System.out.println("  PASS " + label + " -> 空");
        } else {
            fail++;
            System.out.println("  FAIL " + label + " -> [" + normalizeWsUrl(in) + "]");
        }
    }

    public static void main(String[] args) {
        System.out.println("[1] 只填 IP：自动补 ws:// 与 :8081");
        eq("纯 IP", normalizeWsUrl("192.168.1.10"), "ws://192.168.1.10:8081");
        eq("首尾空格", normalizeWsUrl("  192.168.1.10  "), "ws://192.168.1.10:8081");
        eq("域名", normalizeWsUrl("gobang.example.com"), "ws://gobang.example.com:8081");
        eq("localhost", normalizeWsUrl("localhost"), "ws://localhost:8081");

        System.out.println("[2] 玩家自带端口：不再补 8081");
        eq("IP+端口", normalizeWsUrl("192.168.1.10:9000"), "ws://192.168.1.10:9000");
        eq("IPv6 方括号", normalizeWsUrl("[fe80::1]:8081"), "ws://[fe80::1]:8081");

        System.out.println("[3] 玩家照旧输整串：也认，且不重复补");
        eq("完整 ws", normalizeWsUrl("ws://192.168.1.10:8081"), "ws://192.168.1.10:8081");
        eq("https 转 wss", normalizeWsUrl("https://game.example.com"), "wss://game.example.com");
        eq("http 转 ws", normalizeWsUrl("http://1.2.3.4"), "ws://1.2.3.4");
        eq("尾部斜杠", normalizeWsUrl("ws://1.2.3.4:8081/"), "ws://1.2.3.4:8081");

        System.out.println("[4] 留空 / 垃圾输入：清空而不是存半截");
        reject("空字符串", "");
        reject("全空格", "   ");
        reject("只有斜杠", "//");
        reject("null", null);

        System.out.println("[5] 输入框回显：只给 IP，不给前缀和默认端口");
        eq("默认端口不显示", displayHost("ws://192.168.1.10:8081"), "192.168.1.10");
        eq("自定义端口保留", displayHost("ws://192.168.1.10:9000"), "192.168.1.10:9000");
        eq("wss 去前缀", displayHost("wss://game.example.com"), "game.example.com");
        eq("空值回显空", displayHost(""), "");
        eq("存进去再读出来仍是 IP", displayHost(normalizeWsUrl("192.168.1.10")), "192.168.1.10");

        System.out.println();
        System.out.println("结果：" + pass + " 通过 / " + fail + " 失败");
        if (fail > 0) {
            System.exit(1);
        }
    }
}
"@
# 注意：@"" 里的 $body 已被插值；$ 出现的 Java 片段不存在，无需转义

[IO.File]::WriteAllText((Join-Path $work 'UrlNormTest.java'), $testJava, (New-Object Text.UTF8Encoding $false))

& (Join-Path $jdk 'bin\javac.exe') -encoding UTF-8 -d $work (Join-Path $work 'UrlNormTest.java')
if ($LASTEXITCODE -ne 0) { throw 'javac 编译失败' }

& (Join-Path $jdk 'bin\java.exe') -cp $work UrlNormTest
if ($LASTEXITCODE -ne 0) { throw '断言未全部通过' }
