package com.leapmore.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import javax.net.ssl.HttpsURLConnection;

/** A local JS runtime for the same signed vehicle client as the app, without an Activity. */
final class DirectQuickControl {
    private static final Set<String> vehiclesInFlight = new HashSet<>();
    private final Context context;
    private final String action, widgetSlot;
    private final String targetId, vehicleKey, approval;
    private final QuickAccess access;
    private String enteredPin;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final long deadline = SystemClock.elapsedRealtime() + 30000;
    private final long startedAt = SystemClock.elapsedRealtime();
    private long workerReadyAt;
    private final Runnable timeout = () -> complete("操作超时，请查看车况", "");
    private WebView runtime;
    private volatile boolean finished;

    private final BiConsumer<String, String> result;

    private DirectQuickControl(Context context, String action, String widgetSlot, String targetId, String vehicleKey, String approval, String pin,
                               BiConsumer<String, String> result, QuickAccess access) {
        this.context = context.getApplicationContext();
        this.action = action;
        this.widgetSlot = widgetSlot;
        this.targetId = targetId;
        this.vehicleKey = vehicleKey;
        this.approval = approval;
        this.enteredPin = pin;
        this.result = result;
        this.access = access;
    }

    static void run(Context context, VehicleTile.Action action, String id, String approval, String pin, Consumer<String> notify) {
        run(context, action.key, null, id, approval, pin, () -> {}, (message, effect) -> notify.accept(message));
    }

    static void runWidget(Context context, String action, String slot, String id, Runnable started, BiConsumer<String, String> notify) {
        run(context, action, slot, id, "", "", started, notify);
    }

    private static void run(Context context, String action, String slot, String id, String approval, String pin,
                            Runnable started, BiConsumer<String, String> notify) {
        try {
            QuickAccess access = new QuickAccess(id, slot != null, "prepare".equals(action) || "prepare-2".equals(action));
            String vehicle = new JSONArray().put(access.account).put(access.vin).toString();
            if (!vehiclesInFlight.add(vehicle)) { notify.accept("该车正在执行操作", ""); return; }
            new DirectQuickControl(context, action, slot, id, vehicle, approval, pin, notify, access).start(started);
        } catch (Exception ignored) { notify.accept("绑定的车辆无效", ""); }
    }

    private static String read(InputStream source) throws Exception {
        if (source == null) return "";
        try (InputStream stream = source; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            for (int count; (count = stream.read(buffer)) != -1;) {
                if (out.size() + count > 2_000_000) throw new java.io.IOException();
                out.write(buffer, 0, count);
            }
            return out.toString("UTF-8");
        }
    }

    private void start(Runnable started) {
        try {
            started.run();
            String script = read(context.getAssets().open("public/native/quick.js"));
            runtime = new WebView(context);
            runtime.getSettings().setJavaScriptEnabled(true);
            runtime.getSettings().setAllowFileAccess(false);
            runtime.getSettings().setAllowContentAccess(false);
            runtime.getSettings().setBlockNetworkLoads(true);
            Host host = access.paired ? new PairedHost() : access.cloud ? new CloudHost() : new Host();
            runtime.addJavascriptInterface(host, "QuickHost");
            runtime.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
                @Override public void onPageFinished(WebView view, String url) {
                    if (finished || workerReadyAt != 0) return;
                    workerReadyAt = SystemClock.elapsedRealtime();
                    view.evaluateJavascript(script + "\n;LeapDirect.run(" + JSONObject.quote(action) + "," + JSONObject.quote(targetId) + "," + JSONObject.quote(approval) + ");", null);
                }
            });
            main.postDelayed(timeout, 30000);
            runtime.loadDataWithBaseURL("https://quick.invalid/", "<html></html>", "text/html", "UTF-8", null);
        } catch (Exception ignored) { complete("无法启动快捷控制", ""); }
    }

    private JSONObject current() {
        if (finished || SystemClock.elapsedRealtime() >= deadline) return null;
        try {
            if (widgetSlot != null) {
                if (!WidgetDirectReceiver.canRun(context, widgetSlot, action, targetId)) return null;
                return new JSONObject().put("id", targetId).put("preset", false).put("widgetAction", action);
            }
            JSONObject entry = new JSONObject(LeapWidgetPlugin.storage(context).getString("tiles", "{}")).optJSONObject(action);
            return entry != null && targetId.equals(entry.optString("id")) ? entry : null;
        } catch (Exception ignored) { return null; }
    }

    private String direct() {
        if (!access.cloud || current() == null) return null;
        try {
            synchronized (LeapVaultPlugin.class) {
                if (context.getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE).contains("leapmore-backend")) return null;
                String raw = LeapVaultPlugin.stored(context, "leapmotor-session");
                return access.cloudDevice(raw) != null ? raw : null;
            }
        } catch (Exception ignored) { return null; }
    }

    private boolean activeTarget() {
        return access.paired ? current() != null && BackendTransport.controlAllowed(context, access.account, access.vehicle, access.vin)
            : direct() != null;
    }

    public class Host {
        @JavascriptInterface public String input() { JSONObject entry = current(); return entry == null ? "" : entry.toString(); }
        @JavascriptInterface public void finish(String message, String effect) { main.post(() -> complete(message, effect)); }
    }

    public class VehicleHost extends Host {
        @JavascriptInterface public String enteredPin() {
            return widgetSlot == null && approval.startsWith("pin:") && activeTarget() ? enteredPin : "";
        }
        @JavascriptInterface public String vault(String key) {
            if (!access.permits(key)) return null;
            if ("leapmotor-session".equals(key)) return direct();
            if (!activeTarget()) return null;
            try { return LeapVaultPlugin.stored(context, key); } catch (Exception ignored) { return null; }
        }
    }

    public final class PairedHost extends VehicleHost {
        @JavascriptInterface public String backend(String raw) {
            return !access.paired || current() == null ? "" : BackendTransport.quick(context, targetId, raw, deadline);
        }
    }

    public final class CloudHost extends VehicleHost {
        @JavascriptInterface public String credentials(String account,String device) {
            if (!access.cloud || !access.account.equals(account) || device == null || !device.equals(access.cloudDevice(direct()))) return "binding";
            try {
                String reply = RecorderCloud.session(context,account,device,"",false,"").toString();
                return device.equals(access.cloudDevice(reply)) && device.equals(access.cloudDevice(direct())) ? reply : "binding";
            }
            catch (RecorderCloud.Failure e) { return e.kind; }
            catch (Exception e) { return ""; }
        }
        @JavascriptInterface public boolean session(String previous, String next) {
            synchronized (LeapVaultPlugin.class) {
                return access.acceptsUpdate(previous, next) && previous.equals(direct()) && LeapVaultPlugin.replaceSession(context, previous, next);
            }
        }
        @JavascriptInterface public String http(String raw) {
            HttpsURLConnection connection = null;
            try {
                if (direct() == null) return "";
                JSONObject request = new JSONObject(raw);
                URL url = new URL(request.getString("url"));
                String host = url.getHost().toLowerCase(Locale.ROOT);
                if (!url.getProtocol().equals("https") || url.getUserInfo() != null || url.getPort() != -1 ||
                    !(host.endsWith(".leapmotor.com") || host.endsWith(".leapmotor.cn"))) return "";
                connection = (HttpsURLConnection) url.openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                int remaining = (int) Math.min(6000, deadline - SystemClock.elapsedRealtime());
                if (remaining <= 0) return "";
                connection.setConnectTimeout(remaining); connection.setReadTimeout(remaining);
                connection.setRequestMethod(request.getString("method"));
                JSONObject headers = request.getJSONObject("headers");
                for (java.util.Iterator<String> it = headers.keys(); it.hasNext();) {
                    String key = it.next(); connection.setRequestProperty(key, headers.getString(key));
                }
                if (request.has("body")) {
                    connection.setDoOutput(true);
                    try (java.io.OutputStream stream = connection.getOutputStream()) {
                        stream.write(request.getString("body").getBytes(StandardCharsets.UTF_8));
                    }
                }
                int status = connection.getResponseCode();
                return new JSONObject().put("status", status)
                    .put("body", read(status >= 400 ? connection.getErrorStream() : connection.getInputStream())).toString();
            } catch (Exception ignored) { return ""; }
            finally { if (connection != null) connection.disconnect(); }
        }
    }

    private void complete(String message, String effect) {
        if (finished) return;
        if (widgetSlot == null && !effect.isEmpty() && current() != null) {
            try {
                SharedPreferences store = LeapWidgetPlugin.storage(context);
                JSONArray effects = new JSONArray(store.getString("quick-demo", "[]"));
                if (effects.length() >= 100) effects.remove(0);
                effects.put(new JSONObject(effect));
                store.edit().putString("quick-demo", effects.toString()).apply();
            } catch (Exception ignored) { message = "无法保存模拟车况"; }
        }
        finished = true;
        long finishedAt = SystemClock.elapsedRealtime();
        Log.i("LeapMoreQuick", (widgetSlot == null ? "tile" : "widget")
            + " workerReadyMs=" + (workerReadyAt == 0 ? -1 : workerReadyAt - startedAt)
            + " elapsedMs=" + (finishedAt - startedAt));
        enteredPin = "";
        main.removeCallbacks(timeout);
        vehiclesInFlight.remove(vehicleKey);
        if (runtime != null) { runtime.removeJavascriptInterface("QuickHost"); runtime.destroy(); }
        result.accept(message, effect);
    }
}
