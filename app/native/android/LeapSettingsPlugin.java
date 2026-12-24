package com.leapmore.app;

import android.Manifest;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import androidx.activity.result.ActivityResult;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

@CapacitorPlugin(name = "LeapSettings", permissions = {
    @Permission(alias = "nearby", strings = { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT }),
    @Permission(alias = "bluetoothLocation", strings = { Manifest.permission.ACCESS_FINE_LOCATION })
})
public class LeapSettingsPlugin extends Plugin {
    private int topColor;
    private int bottomColor;
    private boolean darkBars;
    private boolean darkStatus;
    private GradientDrawable barSurface;
    private final AtomicBoolean choosingDocument = new AtomicBoolean();

    @PluginMethod
    public void setSystemBarAppearance(PluginCall call) {
        final int top, bottom;
        try {
            top = Color.parseColor(call.getString("top", "#ffffff"));
            bottom = Color.parseColor(call.getString("bottom", "#ffffff"));
        } catch (IllegalArgumentException | IndexOutOfBoundsException invalid) {
            call.reject("无效的系统栏颜色");
            return;
        }
        getActivity().runOnUiThread(() -> {
            topColor = top;
            bottomColor = bottom;
            darkBars = Boolean.TRUE.equals(call.getBoolean("dark", false));
            darkStatus = Boolean.TRUE.equals(call.getBoolean("darkStatus", darkBars));
            updateSystemBars();
            call.resolve();
        });
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration config) {
        // Reapply the app theme after Capacitor restores the system theme.
        if (topColor != 0) getActivity().getWindow().getDecorView().post(this::updateSystemBars);
    }

    @SuppressWarnings("deprecation")
    private void updateSystemBars() {
        Activity activity = getActivity();
        if (activity == null || activity.isDestroyed()) return;
        Window window = activity.getWindow();
        View decor = window.getDecorView();
        WindowInsets insets = decor.getRootWindowInsets();
        // Some Android 15 three-button bars keep the system's icon colors.
        // When Capacitor pads that region, match its background to the system.
        boolean paddedButtons = Build.VERSION.SDK_INT >= 35 && decor.getPaddingBottom() > 0 && insets != null &&
            insets.getInsets(WindowInsets.Type.tappableElement()).bottom > 0;
        boolean systemDark = (activity.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
            == Configuration.UI_MODE_NIGHT_YES;
        boolean darkNavigation = Build.VERSION.SDK_INT < 26 || (paddedButtons ? systemDark : darkBars);
        int navigation = darkNavigation == darkBars ? bottomColor : darkNavigation ? 0xff26333f : 0xffe4ebf2;
        if (window.getNavigationBarColor() != navigation) window.setNavigationBarColor(navigation);
        if (Build.VERSION.SDK_INT >= 29) window.setNavigationBarContrastEnforced(false);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decor);
        if (controller.isAppearanceLightStatusBars() == darkStatus) controller.setAppearanceLightStatusBars(!darkStatus);
        if (controller.isAppearanceLightNavigationBars() == darkNavigation) controller.setAppearanceLightNavigationBars(!darkNavigation);
        // Capacitor owns decor padding (including the keyboard) on older WebViews.
        // Replacing its background on every tab/sheet change briefly clears these insets.
        int[] colors = {topColor, topColor, navigation, navigation};
        if (barSurface == null || decor.getBackground() != barSurface) {
            int l = decor.getPaddingLeft(), t = decor.getPaddingTop();
            int r = decor.getPaddingRight(), b = decor.getPaddingBottom();
            barSurface = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, colors);
            decor.setBackground(barSurface);
            decor.setPadding(l, t, r, b);
        } else {
            barSurface.setColors(colors);
        }
        if (Build.VERSION.SDK_INT < 35) window.setStatusBarColor(topColor);
    }

    @PluginMethod
    public void checkBluetooth(PluginCall call) {
        JSObject status = bluetoothStatus();
        if (Boolean.TRUE.equals(call.getBoolean("request", false)) && "requestable".equals(status.getString("permission"))) {
            requestPermissionForAlias(bluetoothPermissionAlias(), call, "bluetoothPermissionResult");
            return;
        }
        call.resolve(status);
    }

    @PermissionCallback
    private void bluetoothPermissionResult(PluginCall call) {
        if (call != null) call.resolve(bluetoothStatus());
    }

    private static String bluetoothPermissionAlias() {
        return Build.VERSION.SDK_INT >= 31 ? "nearby" : "bluetoothLocation";
    }

    private JSObject bluetoothStatus() {
        if (!getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) {
            return new JSObject().put("state", "unsupported");
        }
        PermissionState permission = getPermissionState(bluetoothPermissionAlias());
        JSObject status = new JSObject()
            .put("permissionKind", Build.VERSION.SDK_INT >= 31 ? "nearby" : "location")
            .put("permission", permission == PermissionState.GRANTED ? "granted" :
                permission == PermissionState.DENIED ? "settings" : "requestable");
        if (Build.VERSION.SDK_INT < 31) {
            LocationManager location = getContext().getSystemService(LocationManager.class);
            if (location != null) {
                boolean enabled = Build.VERSION.SDK_INT >= 28 ? location.isLocationEnabled() :
                    Settings.Secure.getInt(getContext().getContentResolver(), Settings.Secure.LOCATION_MODE,
                        Settings.Secure.LOCATION_MODE_OFF) != Settings.Secure.LOCATION_MODE_OFF;
                status.put("locationEnabled", enabled);
            }
        } else if (getContext().checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            return status.put("state", "unauthorized");
        }
        try {
            BluetoothManager manager = getContext().getSystemService(BluetoothManager.class);
            BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
            int state = adapter == null ? BluetoothAdapter.ERROR : adapter.getState();
            return status.put("state", state == BluetoothAdapter.STATE_ON ? "ready" :
                state == BluetoothAdapter.STATE_OFF ? "off" : "unavailable");
        } catch (SecurityException unavailable) {
            return status.put("state", "unauthorized");
        }
    }

    @PluginMethod
    public void diagnosticEnvironment(PluginCall call) {
        JSObject facts = new JSObject().put("os", "Android " + Build.VERSION.RELEASE)
            .put("sdk", Build.VERSION.SDK_INT)
            .put("internetPermission", getContext().checkSelfPermission(android.Manifest.permission.INTERNET) == PackageManager.PERMISSION_GRANTED);
        if (Build.VERSION.SDK_INT >= 26) {
            android.content.pm.PackageInfo webView = android.webkit.WebView.getCurrentWebViewPackage();
            if (webView != null) facts.put("webViewVersion", webView.versionName);
        }
        try {
            android.net.ConnectivityManager network = getContext().getSystemService(android.net.ConnectivityManager.class);
            android.net.Network active = network.getActiveNetwork();
            android.net.NetworkCapabilities caps = network.getNetworkCapabilities(active);
            facts.put("activeNetwork", active != null);
            if (caps != null) {
                facts.put("wifi", caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI))
                    .put("cellular", caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR))
                    .put("ethernet", caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET))
                    .put("vpn", caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN))
                    .put("validated", caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED))
                    .put("captivePortal", caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_CAPTIVE_PORTAL));
            }
        } catch (SecurityException unavailable) { /* OS version remains available independently. */ }
        call.resolve(facts);
    }

    private ComponentName launcher(String name) {
        return new ComponentName(getContext(), MainActivity.class.getPackage().getName() + ".Launcher" + name);
    }

    @PluginMethod
    public void getAppIcon(PluginCall call) {
        int original = getContext().getPackageManager().getComponentEnabledSetting(launcher("Original"));
        String icon = original == PackageManager.COMPONENT_ENABLED_STATE_ENABLED ? "original" : "simple";
        call.resolve(new JSObject().put("icon", icon).put("canChange", true));
    }

    @PluginMethod
    public void setAppIcon(PluginCall call) {
        String icon = call.getString("icon", "");
        if (!"simple".equals(icon) && !"original".equals(icon)) { call.reject("应用图标无效"); return; }
        boolean useOriginal = "original".equals(icon);
        ComponentName enable = launcher(useOriginal ? "Original" : "Simple");
        ComponentName disable = launcher(useOriginal ? "Simple" : "Original");
        PackageManager manager = getContext().getPackageManager();
        int flags = PackageManager.DONT_KILL_APP;
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                manager.setComponentEnabledSettings(Arrays.asList(
                    new PackageManager.ComponentEnabledSetting(enable, PackageManager.COMPONENT_ENABLED_STATE_ENABLED, flags),
                    new PackageManager.ComponentEnabledSetting(disable, PackageManager.COMPONENT_ENABLED_STATE_DISABLED, flags)));
            } else {
                int previous = manager.getComponentEnabledSetting(enable);
                manager.setComponentEnabledSetting(enable, PackageManager.COMPONENT_ENABLED_STATE_ENABLED, flags);
                try {
                    manager.setComponentEnabledSetting(disable, PackageManager.COMPONENT_ENABLED_STATE_DISABLED, flags);
                } catch (RuntimeException failed) {
                    manager.setComponentEnabledSetting(enable, previous, flags);
                    throw failed;
                }
            }
            call.resolve();
        } catch (RuntimeException failed) { call.reject("系统未能切换应用图标"); }
    }

    private static final String LEAPMOTOR_APP = "com.dahua.leapmotor";

    // Rebuild a plain launcher intent. Do not forward any URL, options, extras,
    // vehicle identity, credentials or commands from the WebView or resolver.
    static Intent officialAppIntent(Intent resolved) {
        ComponentName component = resolved == null ? null : resolved.getComponent();
        if (component == null || !LEAPMOTOR_APP.equals(component.getPackageName())) return null;
        return Intent.makeMainActivity(component).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    @PluginMethod
    public void openLeapmotorApp(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                PackageManager manager = getContext().getPackageManager();
                Intent launcher = officialAppIntent(manager.getLaunchIntentForPackage(LEAPMOTOR_APP));
                if (launcher != null) {
                    getActivity().startActivity(launcher);
                    call.resolve();
                    return;
                }
            } catch (RuntimeException ignored) { /* Unavailable or blocked by the device. */ }
            call.reject("无法打开零跑 App");
        });
    }

    @PluginMethod
    public void openAmap(PluginCall call) {
        Uri app = Uri.parse(call.getString("app", ""));
        Uri web = Uri.parse(call.getString("web", ""));
        if (!"amapuri".equals(app.getScheme()) || !"route".equals(app.getHost()) || !"/plan/".equals(app.getPath())
            || !"https".equals(web.getScheme()) || !"uri.amap.com".equals(web.getHost()) || !"/navigation".equals(web.getPath())) {
            call.reject("导航地址无效");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(new Intent(Intent.ACTION_VIEW, app).setPackage("com.autonavi.minimap"));
                call.resolve();
            } catch (android.content.ActivityNotFoundException | SecurityException unavailable) {
                try { getActivity().startActivity(new Intent(Intent.ACTION_VIEW, web)); call.resolve(); }
                catch (RuntimeException ignored) { call.reject("无法打开高德地图"); }
            }
        });
    }

    @PluginMethod
    public void checkBackground(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            NotificationManager notifications = getContext().getSystemService(NotificationManager.class);
            NotificationChannel channel = Build.VERSION.SDK_INT >= 26
                ? notifications.getNotificationChannel(LeapRecordingService.CHANNEL) : null;
            NotificationChannel reminder = Build.VERSION.SDK_INT >= 35
                ? notifications.getNotificationChannel(LeapRecordingService.RESUME_CHANNEL) : null;
            boolean notificationsEnabled = notifications.areNotificationsEnabled();
            PowerManager power = getContext().getSystemService(PowerManager.class);
            ActivityManager activity = getContext().getSystemService(ActivityManager.class);
            call.resolve(new JSObject()
                .put("manufacturer", Build.MANUFACTURER).put("brand", Build.BRAND)
                .put("sdk", Build.VERSION.SDK_INT).put("release", Build.VERSION.RELEASE)
                .put("notifications", notificationsEnabled && (Build.VERSION.SDK_INT < 26
                    || channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE))
                .put("timeoutNotifications", notificationsEnabled && (Build.VERSION.SDK_INT < 35
                    || reminder == null || reminder.getImportance() != NotificationManager.IMPORTANCE_NONE))
                .put("batteryUnrestricted", power.isIgnoringBatteryOptimizations(getContext().getPackageName()))
                .put("backgroundRestricted", Build.VERSION.SDK_INT >= 28 ? activity.isBackgroundRestricted() : JSONObject.NULL)
                .put("powerSave", power.isPowerSaveMode()).put("recording", LeapRecordingService.isRunning())
                .put("recordingType", LeapRecordingService.runningType()));
        });
    }

    // This file is app-private until the user chooses a new document. Neither
    // the cache path nor the final destination is supplied by the web layer.
    private File pendingApk;
    private boolean destroyed;

    @PluginMethod
    public void downloadPackage(PluginCall call) {
        final URI url;
        final String name;
        try {
            url = URI.create(call.getString("url", ""));
            name = ApkDownload.filename(url);
        } catch (IOException | IllegalArgumentException invalid) {
            call.reject("安装包地址无效");
            return;
        }
        if (!choosingDocument.compareAndSet(false, true)) {
            call.reject("已有文件正在保存");
            return;
        }
        Activity activity = getActivity();
        // Never block Capacitor's serial queue during a large download.
        new Thread(() -> {
            File file = null;
            try {
                file = File.createTempFile("leapmore-update-", ".apk", activity.getCacheDir());
                ApkDownload.fetch(activity, url, file);
                File ready = file;
                activity.runOnUiThread(() -> {
                    try {
                        if (destroyed || activity.isFinishing() || activity.isDestroyed()) throw new IllegalStateException();
                        pendingApk = ready;
                        launchPicker(call, name, "application/vnd.android.package-archive", "saveDownloadedPackage");
                    } catch (RuntimeException error) {
                        pendingApk = null;
                        ready.delete();
                        choosingDocument.set(false);
                        call.reject("无法打开系统保存窗口");
                    }
                });
            } catch (Exception error) {
                if (file != null) file.delete();
                choosingDocument.set(false);
                call.reject("安装包下载或校验失败");
            }
        }, "LeapMore-APK").start();
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        if (pendingApk != null) pendingApk.delete();
        pendingApk = null;
        super.handleOnDestroy();
    }

    @ActivityCallback
    private void saveDownloadedPackage(PluginCall call, ActivityResult result) {
        File file = pendingApk;
        pendingApk = null;
        Uri target = result.getData() == null ? null : result.getData().getData();
        if (call == null || file == null || result.getResultCode() != Activity.RESULT_OK ||
                target == null || !"content".equals(target.getScheme())) {
            if (file != null) file.delete();
            choosingDocument.set(false);
            if (call != null) {
                if (result.getResultCode() == Activity.RESULT_CANCELED) call.resolve(new JSObject().put("saved", false));
                else call.reject("未能保存安装包");
            }
            return;
        }
        ContentResolver resolver = getContext().getContentResolver();
        new Thread(() -> {
            // ACTION_CREATE_DOCUMENT returns a fresh URI even for a duplicate name.
            // Reject providers reporting prior content. Only clean up a new, empty target.
            boolean empty = false;
            try {
                try (Cursor entry = resolver.query(target, new String[]{OpenableColumns.SIZE}, null, null, null)) {
                    if (entry != null && entry.moveToFirst() && !entry.isNull(0)) {
                        long length = entry.getLong(0);
                        if (length > 0) throw new IOException();
                        empty = length == 0;
                    }
                }
                try (InputStream input = new FileInputStream(file);
                     OutputStream output = resolver.openOutputStream(target, "w")) {
                    if (output == null) throw new IOException();
                    ApkDownload.copy(input, output, file.length());
                }
            } catch (Exception error) {
                if (empty) {
                    try { DocumentsContract.deleteDocument(resolver, target); }
                    catch (Exception ignored) { /* Providers may not allow deletion. */ }
                }
                call.reject("无法写入安装包");
                return;
            } finally {
                file.delete();
                choosingDocument.set(false);
            }
            call.resolve(new JSObject().put("saved", true));
        }, "LeapMore-APK-save").start();
    }

    @PluginMethod
    public void saveCsv(PluginCall call) { saveText(call); }

    @PluginMethod
    public void saveText(PluginCall call) {
        String name = call.getString("name", "");
        if (!name.matches("[a-zA-Z0-9_-]+\\.(?:csv|txt)") || call.getString("text") == null) {
            call.reject("文件名或文本无效");
            return;
        }
        chooseDocument(call, name, name.endsWith(".txt") ? "text/plain" : "text/csv");
    }

    @PluginMethod
    public void saveRewardImage(PluginCall call) {
        chooseDocument(call, "LeapMore-微信赞赏码.png", "image/png");
    }

    @PluginMethod
    public void saveTripFile(PluginCall call) {
        try {
            File source = tripFile(call);
            String mime = source.getName().endsWith(".png") ? "image/png" :
                    source.getName().endsWith(".txt") ? "text/plain" : "text/csv";
            chooseDocument(call, call.getString("name"), mime);
        } catch (IOException | SecurityException invalid) {
            call.reject("行程文件无效或已过期");
        }
    }

    @PluginMethod
    public void saveModelFile(PluginCall call) {
        try {
            File model = modelFile(call);
            String mime = model.getName().endsWith(".zip") ? "application/zip" :
                    model.getName().endsWith(".glb") ? "model/gltf-binary" : "application/octet-stream";
            chooseDocument(call, call.getString("name"), mime);
        } catch (IOException | SecurityException invalid) {
            call.reject("模型文件无效或已过期");
        }
    }

    // Resolve only an app-private cache entry, never a caller-provided path.
    private File cachedFile(PluginCall call, String name, int bytes) throws IOException {
        String token = call.getString("token", "");
        if (!token.matches("[0-9a-f]{32}") || bytes <= 0) throw new IOException();
        File cache = getContext().getCacheDir().getCanonicalFile();
        File file = new File(cache, "leapmore-export-" + token + name.substring(name.length() - 4));
        if (!file.equals(file.getCanonicalFile()) || !file.isFile() || file.length() != bytes) throw new IOException();
        return file;
    }

    private File modelFile(PluginCall call) throws IOException {
        String name = call.getString("name", "");
        int bytes = call.getInt("bytes", 0);
        boolean glb = name.endsWith(".glb");
        boolean zip = name.endsWith(".zip");
        if (!name.matches("leapmore-model-[0-9]{8}-[0-9]{6}\\.(?:fbx|glb|zip)") ||
                bytes < (zip ? 30 : glb ? 24 : 28) || bytes > (zip ? 65 : 32) * 1024 * 1024) throw new IOException();
        File file = cachedFile(call, name, bytes);
        byte[] header = new byte[23];
        try (DataInputStream input = new DataInputStream(new FileInputStream(file))) {
            input.readFully(header);
        }
        ByteBuffer view = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN);
        if (zip) {
            if (view.getInt(0) != 0x04034b50) throw new IOException();
        } else if (glb) {
            int jsonLength = view.getInt(12);
            if (view.getInt(0) != 0x46546c67 || view.getInt(4) != 2 || view.getInt(8) != bytes ||
                    bytes % 4 != 0 || view.getInt(16) != 0x4e4f534a || jsonLength <= 0 ||
                    jsonLength % 4 != 0 || jsonLength > bytes - 20) throw new IOException();
        } else if (!Arrays.equals(header, "Kaydara FBX Binary  \000\032\000".getBytes(StandardCharsets.US_ASCII))) {
            throw new IOException();
        }
        return file;
    }

    private File tripFile(PluginCall call) throws IOException {
        String name = call.getString("name", "");
        int bytes = call.getInt("bytes", 0);
        if (!name.matches("leapmore-(?:track-[0-9]{8}-[0-9]{6}\\.(?:csv|png)|archive-[0-9]{8}-[0-9]{6}\\.txt)")) {
            throw new IOException();
        }
        File file = cachedFile(call, name, bytes);
        if (name.endsWith(".png")) {
            byte[] header = new byte[16];
            try (DataInputStream input = new DataInputStream(new FileInputStream(file))) {
                input.readFully(header);
            }
            if (bytes < 45 || !Arrays.equals(header, new byte[] {
                (byte) 137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82
            })) throw new IOException();
        }
        return file;
    }

    private void chooseDocument(PluginCall call, String name, String mimeType) {
        if (!choosingDocument.compareAndSet(false, true)) {
            call.reject("已有文件正在保存");
            return;
        }
        try { launchPicker(call, name, mimeType, "writeDocument"); }
        catch (RuntimeException ignored) {
            choosingDocument.set(false);
            call.reject("无法打开系统保存窗口");
        }
    }

    private void launchPicker(PluginCall call, String name, String mimeType, String callback) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.setType(mimeType);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        startActivityForResult(call, intent, callback);
    }

    @ActivityCallback
    private void writeDocument(PluginCall call, ActivityResult result) {
        choosingDocument.set(false);
        if (call == null) return;
        Uri target = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() == Activity.RESULT_CANCELED) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || target == null) {
            call.reject("未能获取文件保存位置");
            return;
        }
        // The system picker returns on the UI thread. Stream file contents on
        // the plugin queue, including when the destination is a cloud provider.
        bridge.execute(() -> writeDocumentContents(call, target));
    }

    private void writeDocumentContents(PluginCall call, Uri target) {
        boolean model = "saveModelFile".equals(call.getMethodName());
        File source;
        try {
            // The process may have been suspended while the system picker was open.
            source = model ? modelFile(call) : "saveTripFile".equals(call.getMethodName()) ? tripFile(call) : null;
        } catch (IOException | SecurityException invalid) {
            call.reject(model ? "模型文件无效或已过期" : "行程文件无效或已过期");
            return;
        }
        try (OutputStream output = getContext().getContentResolver().openOutputStream(target, "wt")) {
            if (output == null) throw new IllegalStateException("Missing output stream");
            if (source != null || "saveRewardImage".equals(call.getMethodName())) {
                try (InputStream input = source != null ? new FileInputStream(source) :
                        getContext().getAssets().open("public/assets/wechat-reward-qr.png")) {
                    byte[] buffer = new byte[32768];
                    long remaining = source == null ? Long.MAX_VALUE : call.getInt("bytes", 0);
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        remaining -= count;
                        if (remaining < 0) throw new IOException();
                        output.write(buffer, 0, count);
                    }
                    if (source != null && remaining != 0) throw new IOException();
                }
            } else {
                output.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) { call.reject("无法写入文件"); return; }
        call.resolve(new JSObject().put("saved", true));
    }

    @PluginMethod
    public void open(PluginCall call) {
        String target = call.getString("target", "app");
        Intent app = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
        Intent intent = app;
        if ("notifications".equals(target) || "timeout-notifications".equals(target)) {
            intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            NotificationManager manager = getContext().getSystemService(NotificationManager.class);
            if ("timeout-notifications".equals(target) && Build.VERSION.SDK_INT >= 35
                && manager.areNotificationsEnabled() && manager.getNotificationChannel(LeapRecordingService.RESUME_CHANNEL) != null) {
                intent.setAction(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_CHANNEL_ID, LeapRecordingService.RESUME_CHANNEL);
            }
        } else if ("battery".equals(target)) {
            intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
        } else if ("bluetooth".equals(target)) {
            intent = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
        } else if ("location".equals(target)) {
            intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
        }
        try { getActivity().startActivity(intent); call.resolve(); }
        catch (RuntimeException ignored) {
            try { getActivity().startActivity(app); call.resolve(); }
            catch (RuntimeException failed) { call.reject("无法打开系统设置"); }
        }
    }
}
