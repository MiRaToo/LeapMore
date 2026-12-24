package com.leapmore.app;

import static org.junit.Assert.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import org.junit.Test;

public class ApkDownloadTest {
    private static final String FILE = "LeapMore-v0.2.1-android.apk";
    private static final String SITE = "https://leapmore.mirato66.cloud/downloads/" + FILE + "?v=abcdef1234567890";
    private static final String GITHUB = "https://github.com/MiRaToo/LeapMore/releases/download/v0.2.1/" + FILE;
    private static final String CDN = "https://release-assets.githubusercontent.com/github-production-release-asset/123/abc?token=test";

    @Test public void onlyKnownApkSources() throws Exception {
        assertEquals(FILE, ApkDownload.filename(URI.create(SITE)));
        assertEquals(FILE, ApkDownload.filename(URI.create(GITHUB)));
        assertEquals(FILE, ApkDownload.filename(URI.create(GITHUB.replace("github.com/MiRaToo", "gitcode.com/MiraRato"))));
        for (String bad : new String[]{SITE.replace("https:", "http:"), SITE.replace(".cloud", ".cloud.example"),
                SITE.replace(".cloud", ".cloud:8443"), SITE.replace(".cloud", ".cloud@example.com"),
                SITE.replace("downloads/", "downloads/../"), SITE.replace(FILE, "x%2fy.apk"),
                SITE.replace(FILE, "x.ipa"), SITE + "#file", SITE + "&x=1", GITHUB.replace("MiRaToo", "other"), CDN}) {
            assertThrows(IOException.class, () -> ApkDownload.filename(URI.create(bad)));
        }
    }

    @Test public void restrictRedirectsToExpectedPackageAndReleaseCdn() throws Exception {
        assertEquals(URI.create(CDN), ApkDownload.redirect(URI.create(GITHUB), CDN, FILE));
        assertEquals(URI.create(GITHUB), ApkDownload.redirect(URI.create(SITE), GITHUB, FILE));
        for (String bad : new String[]{null, CDN.replace("https:", "http:"), CDN.replace(".com", ".com.example"),
                CDN.replace("github-production-release-asset", "other"), SITE.replace(FILE, "other.apk")}) {
            assertThrows(IOException.class, () -> ApkDownload.redirect(URI.create(GITHUB), bad, FILE));
        }
    }

    @Test public void streamLimitsAndTruncation() throws Exception {
        byte[] content = new byte[65537];
        content[65536] = 13;
        for (long length : new long[]{-1, content.length}) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            ApkDownload.copy(new ByteArrayInputStream(content), output, length);
            assertArrayEquals(content, output.toByteArray());
        }
        for (long length : new long[]{0, 65536, 65538, 256L * 1024 * 1024 + 1}) {
            assertThrows(IOException.class, () -> ApkDownload.copy(
                new ByteArrayInputStream(content), new ByteArrayOutputStream(), length));
        }
        assertThrows(IOException.class, () -> ApkDownload.copy(
            new ByteArrayInputStream(new byte[0]), new ByteArrayOutputStream(), -1));
    }
}
