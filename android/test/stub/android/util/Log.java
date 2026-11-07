package android.util;

/** 桌面 JVM 冒烟测试用的 Log 替身（真实运行时用 Android 的 Log） */
public final class Log {
    public static int i(String tag, String msg) {
        System.out.println("I/" + tag + ": " + msg);
        return 0;
    }

    public static int w(String tag, String msg) {
        System.out.println("W/" + tag + ": " + msg);
        return 0;
    }

    public static int e(String tag, String msg) {
        System.out.println("E/" + tag + ": " + msg);
        return 0;
    }
}
