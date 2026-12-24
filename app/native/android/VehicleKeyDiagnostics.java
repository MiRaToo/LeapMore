package com.leapmore.app;

import android.content.Context;
import android.os.SystemClock;
import org.json.JSONArray;
import org.json.JSONObject;

/** Main-thread only. Keep the three most recent manual and three automatic attempts
 * for one account + vehicle. No addresses, advertisements, payloads or error text. */
final class VehicleKeyDiagnostics {
    enum Step {
        BEGIN, SCAN, FOUND, CONNECT, CONNECTED, SERVICES, SUBSCRIBE, AUTH, AUTHENTICATED,
        CONFIG, CONFIGURED, READY, SCAN_FAILED, LINK_LOST, SERVICE_FAILED, SUBSCRIBE_FAILED,
        WRITE_FAILED, EXPIRED, REJECTED, RADIO_OFF, CLOSED, INVALID_RESPONSE, SAVE_FAILED, STOPPED,
        AUTH_RETRY, RECONNECT_AUTH, RECONNECT_FALLBACK, CONFIG_PENDING, AREA_EVENT
    }
    private static final String STORE = "leapmore.ble.trace.v1";
    private final Context context;
    private final String scope;
    private final boolean automatic;
    private final long at = System.currentTimeMillis(), start = SystemClock.elapsedRealtime();
    private final JSONArray events = new JSONArray(), history = new JSONArray();

    private static JSONArray previous(Context context, String scope) {
        try {
            String raw = context.getSharedPreferences(STORE, Context.MODE_PRIVATE).getString("recent", "");
            if (raw != null && raw.length() > 0 && raw.length() < 64_000) {
                JSONObject saved = new JSONObject(raw);
                if (scope.equals(saved.opt("scope"))) return saved.getJSONArray("runs");
            }
        } catch (Exception ignored) { }
        return new JSONArray();
    }

    VehicleKeyDiagnostics(Context context, String account, String vin, boolean automatic) {
        this.context = context;
        this.automatic = automatic;
        String key = null;
        try {
            key = PairedKeyGrant.digest(account + "\n" + vin);
            JSONArray old = previous(context, key);
            int manual = automatic ? 3 : 2, auto = automatic ? 2 : 3;
            for (int index = 0; index < Math.min(old.length(), 6); index++) {
                JSONObject row = old.getJSONObject(index);
                if ((row.getBoolean("automatic") ? auto-- : manual--) > 0) history.put(row);
            }
        } catch (Exception ignored) { }
        scope = key;
        note(Step.BEGIN);
    }

    void note(Step step) { note(step, null); }
    void note(Step step, Integer code) {
        try {
            if (events.length() >= 32) events.remove(16);
            JSONObject event = new JSONObject().put("step", step.name())
                .put("ms", Math.max(0, SystemClock.elapsedRealtime() - start));
            if (code != null && code != 0) event.put("code", code);
            events.put(event);
        } catch (Exception ignored) { }
    }

    private JSONArray snapshot() throws Exception {
        JSONArray runs = new JSONArray().put(new JSONObject().put("at", at).put("automatic", automatic)
            .put("events", new JSONArray(events.toString())));
        for (int i = 0; i < history.length(); i++) runs.put(history.get(i));
        return runs;
    }

    // Persist on completion rather than writing to disk for every radio callback.
    void save() {
        if (scope == null) return;
        try {
            String data = new JSONObject().put("scope", scope).put("runs", snapshot()).toString();
            context.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit().putString("recent", data).apply();
        } catch (Exception ignored) { }
    }

    static JSONArray read(Context context, String account, String vin, VehicleKeyDiagnostics active) throws Exception {
        String key = PairedKeyGrant.digest(account + "\n" + vin);
        return active != null && key.equals(active.scope) ? active.snapshot() : previous(context, key);
    }

    void end(String reason) {
        // The UI string never enters the report. Only the known category is saved.
        Step step = Step.CLOSED;
        if (reason != null) {
            if (reason.contains("超时") || reason.startsWith("未发现") || reason.contains("未确认")) step = Step.EXPIRED;
            else if (reason.contains("拒绝")) step = Step.REJECTED;
            else if (reason.contains("手机蓝牙已关闭")) step = Step.RADIO_OFF;
            else if (reason.contains("回执无法验证") || reason.contains("证书无效")) step = Step.INVALID_RESPONSE;
            else if (reason.contains("无法安全保存")) step = Step.SAVE_FAILED;
            else if (reason.contains("已停止") || reason.contains("取消")) step = Step.STOPPED;
            else if (reason.contains("写入失败")) step = Step.WRITE_FAILED;
        }
        // Preserve a precise GATT failure as the final event.
        JSONObject last = events.optJSONObject(events.length() - 1);
        String previous = last == null ? "" : last.optString("step");
        if (!previous.endsWith("_FAILED") && !previous.equals("LINK_LOST") && !previous.equals(step.name())) note(step);
        save();
    }
}
