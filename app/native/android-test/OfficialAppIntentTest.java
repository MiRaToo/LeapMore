package com.leapmore.app;

import static org.junit.Assert.*;

import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import java.util.Collections;
import org.junit.Test;

/** Only construct intents. No app is installed or started by this test. */
public final class OfficialAppIntentTest {
    @Test public void requiresASpecificResolvedLauncher() {
        assertNull(LeapSettingsPlugin.officialAppIntent(null));
        assertNull(LeapSettingsPlugin.officialAppIntent(new Intent(Intent.ACTION_MAIN)));
        assertNull(LeapSettingsPlugin.officialAppIntent(new Intent()
            .setComponent(new ComponentName("com.example.unrelated", "Launcher"))));
    }

    @Test public void externalShortcutIsOnlyAMainActivityLaunch() {
        ComponentName target = new ComponentName("com.dahua.leapmotor", "FixtureLauncher");
        Intent incoming = new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.invalid"))
            .setComponent(target).putExtra("vehicle", "fixture").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Intent result = LeapSettingsPlugin.officialAppIntent(incoming);
        assertEquals(target, result.getComponent());
        assertEquals(Intent.ACTION_MAIN, result.getAction());
        assertEquals(Collections.singleton(Intent.CATEGORY_LAUNCHER), result.getCategories());
        assertNull(result.getExtras());
        assertNull(result.getData());
        assertNull(result.getClipData());
        assertEquals(Intent.FLAG_ACTIVITY_NEW_TASK, result.getFlags());
    }
}
