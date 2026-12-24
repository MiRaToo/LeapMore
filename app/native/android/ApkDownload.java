package com.leapmore.app;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.util.concurrent.TimeUnit;
import okhttp3.Authenticator;
import okhttp3.CookieJar;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/** User-initiated APK exports only. Never pass a web session or install the file. */
final class ApkDownload {
    private static final long MAX_BYTES = 256L * 1024 * 1024;
    private static final String SITE = "leapmore.mirato66.cloud";
    private static final String GITHUB = "github.com";
    private static final String GITCODE = "gitcode.com";

    static String filename(URI uri) throws IOException {
        String path = uri.getRawPath();
        if (!"https".equals(uri.getScheme()) || uri.getRawFragment() != null || path == null)
            throw new IOException();
        String host = uri.getRawAuthority();
        if (SITE.equals(host)) {
            if (!path.startsWith("/downloads/") || path.lastIndexOf('/') != "/downloads".length()
                    || (uri.getRawQuery() != null && !uri.getRawQuery().matches("v=[a-f0-9]{16}")))
                throw new IOException();
        } else {
            String root = GITHUB.equals(host) ? "/MiRaToo/LeapMore/releases/download/" :
                GITCODE.equals(host) ? "/MiraRato/LeapMore/releases/download/" : null;
            if (root == null || uri.getRawQuery() != null || !path.startsWith(root)
                    || !path.substring(root.length()).matches("v?[0-9]+[.][0-9]+[.][0-9]+(?:[-+][a-zA-Z0-9.+_-]+)?/[^/]+"))
                throw new IOException();
        }
        String name = path.substring(path.lastIndexOf('/') + 1).replace("%2B", "+");
        if (!name.matches("[a-zA-Z0-9][a-zA-Z0-9._+-]{0,180}[.](?i:apk)")) throw new IOException();
        return name;
    }

    // GitHub's signed CDN URLs have a different filename and a temporary query.
    static URI redirect(URI from, String location, String expected) throws IOException {
        if (location == null || location.indexOf('\\') >= 0) throw new IOException();
        URI to = from.resolve(location);
        String host = to.getRawAuthority();
        if (GITHUB.equals(from.getRawAuthority()) && "https".equals(to.getScheme()) && to.getRawFragment() == null
                && "release-assets.githubusercontent.com".equals(host)
                && to.getRawPath().startsWith("/github-production-release-asset/"))
            return to;
        if (!filename(to).equals(expected)) throw new IOException();
        return to;
    }

    private static final class Client {
        static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES).authenticator(Authenticator.NONE).proxyAuthenticator(Authenticator.NONE)
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .connectTimeout(15, TimeUnit.SECONDS).readTimeout(45, TimeUnit.SECONDS)
            .callTimeout(10, TimeUnit.MINUTES).build();
    }

    static void fetch(Context context, URI url, File file) throws IOException {
        String expected = filename(url);
        for (int hop = 0; hop <= 4; hop++) {
            Request request = new Request.Builder().url(url.toString()).header("Accept-Encoding", "identity").build();
            try (Response response = Client.HTTP.newCall(request).execute()) {
                if (response.isRedirect()) {
                    url = redirect(url, response.header("Location"), expected);
                    continue;
                }
                if (response.code() != 200 || response.header("Content-Range") != null) throw new IOException();
                try (OutputStream out = new FileOutputStream(file)) {
                    copy(response.body().byteStream(), out, response.body().contentLength());
                }
                verifyArchive(context, file);
                return;
            }
        }
        throw new IOException();
    }

    static void copy(InputStream in, OutputStream out, long length) throws IOException {
        if (length == 0 || length > MAX_BYTES) throw new IOException();
        byte[] buffer = new byte[65536];
        long bytes = 0;
        int count;
        while ((count = in.read(buffer)) != -1) {
            bytes += count;
            if (bytes > MAX_BYTES || (length >= 0 && bytes > length)) throw new IOException();
            out.write(buffer, 0, count);
        }
        if (bytes == 0 || (length >= 0 && bytes != length)) throw new IOException();
    }

    @SuppressWarnings("deprecation")
    private static void verifyArchive(Context context, File file) throws IOException {
        // Require a signed APK for our package, not an HTML error page or an unrelated ZIP.
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo info = context.getPackageManager().getPackageArchiveInfo(file.getPath(), flags);
        if (info == null || !context.getPackageName().equals(info.packageName)) throw new IOException();
        if (Build.VERSION.SDK_INT >= 28) {
            if (info.signingInfo == null || info.signingInfo.getApkContentsSigners().length == 0) throw new IOException();
        } else if (info.signatures == null || info.signatures.length == 0) throw new IOException();
    }
}
