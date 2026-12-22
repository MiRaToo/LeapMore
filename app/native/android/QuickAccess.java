package com.leapmore.app;

import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** A single native invocation is bound to one account, vehicle and PIN namespace. */
final class QuickAccess {
    final String account, vehicle, vin;
    final boolean cloud, paired;
    private final String pin, identity;

    QuickAccess(String target, boolean widget, boolean preset) throws Exception {
        JSONArray ids = new JSONArray(target);
        if (ids.length() != (preset ? 4 : 3) || (widget && preset)) throw new IllegalArgumentException();
        for (int i = 0; i < ids.length(); i++) {
            if (!(ids.get(i) instanceof String text) || text.trim().isEmpty()) throw new IllegalArgumentException();
        }
        String profile = ids.getString(0);
        cloud = profile.startsWith("cloud:") && !profile.substring(6).trim().isEmpty();
        paired = profile.matches("backend:(?:[a-zA-Z0-9._-]|%3A){1,128}:(?:[a-zA-Z0-9._-]|%3A){1,128}");
        if (!cloud && !paired && !"demo".equals(profile)) throw new IllegalArgumentException();
        account = cloud ? profile.substring(6) : profile;
        vehicle = ids.getString(1);
        vin = ids.getString(2);
        String upper = vin.toUpperCase(Locale.ROOT);
        String scope = new JSONArray().put(account).put(upper).toString().replace("\\/", "/");
        pin = (widget ? "widget" : "shortcut") + "-control:pin:" + RecorderCloud.digest("SHA-256", scope);
        identity = "state-identity:" + RecorderCloud.digest("SHA-256", account + "\n" + upper.trim());
    }

    boolean permits(String key) {
        return ((paired || cloud) && pin.equals(key)) || (cloud && ("leapmotor-session".equals(key) || identity.equals(key)));
    }

    String cloudDevice(String raw) {
        if (!cloud || raw == null) return null;
        try {
            JSONObject login = new JSONObject(raw);
            if (login.has("accountScope") || login.has("instanceId") ||
                !account.equals(login.getJSONObject("account").opt("userId")) ||
                !(login.opt("deviceId") instanceof String device) || device.isEmpty()) return null;
            JSONArray cars = login.getJSONArray("vehicles");
            int matches = 0;
            for (int i = 0; i < cars.length(); i++) {
                JSONObject car = cars.getJSONObject(i);
                if (!vehicle.equals(car.opt("id"))) continue;
                if (!vin.equals(car.opt("vin"))) return null;
                matches++;
            }
            return matches == 1 ? device : null;
        } catch (Exception ignored) { return null; }
    }

    boolean acceptsUpdate(String previous, String next) {
        String device = cloudDevice(previous);
        return device != null && device.equals(cloudDevice(next));
    }
}
