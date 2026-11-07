package android.content.res;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;

/** 桌面 JVM 冒烟测试用的 AssetManager 替身：把 assets 目录当 apk 内 assets 用 */
public class AssetManager {

    private final File root;

    public AssetManager(File root) {
        this.root = root;
    }

    public InputStream open(String fileName) throws IOException {
        File f = new File(root, fileName);
        if (!f.isFile()) {
            throw new IOException("asset not found: " + fileName);
        }
        return new FileInputStream(f);
    }
}
