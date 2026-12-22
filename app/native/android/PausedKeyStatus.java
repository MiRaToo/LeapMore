package com.leapmore.app;

import java.net.URI;
import java.util.HashSet;
import java.util.Locale;
import java.util.function.Predicate;
import org.json.JSONArray;
import org.json.JSONObject;

/** Local history only. This is neither a credential decoder nor a grant to use a key. */
final class PausedKeyStatus {
    private static final String VIN = "[A-HJ-NPR-Z0-9]{17}";
    private static final String ID = "[A-Za-z0-9._:-]{1,128}";

    interface Metadata {
        JSONObject read() throws Exception;
    }

    static String check(String scope, String vehicle, JSONObject pairing, Predicate<String> isLANBase,
                        Metadata saved, long now) {
        try {
            if (scope == null || vehicle == null || vehicle.trim().isEmpty() || !paired(pairing, scope, isLANBase))
                return "unknown";
            String vin = authorizedVIN(pairing.optJSONArray("vehicles"), vehicle, now);
            if (vin == null) return "unknown";

            // Only inspect the local record after the requested car has been uniquely identified.
            JSONObject record = saved.read();
            if (record == null) return "none";
            if (!(record.opt("vin") instanceof String previous) || !previous.matches(VIN)) return "unknown";
            if (!vin.equals(previous)) return "none";
            if (!Boolean.TRUE.equals(record.opt("paused")) || !(record.opt("pending") instanceof Boolean pending)
                || record.has("sharedUntil") && !current(record.opt("sharedUntil"), now)) return "unknown";
            return pending ? "pending" : "paused";
        } catch (Exception ignored) { return "unknown"; }
    }

    private static boolean paired(JSONObject pairing, String scope, Predicate<String> isLANBase) {
        if (pairing == null || !scope.equals(pairing.opt("accountScope"))
            || !(pairing.opt("instanceId") instanceof String instance) || !instance.matches(ID)
            || !(pairing.opt("deviceId") instanceof String device) || !device.matches(ID)
            || !scope.equals("backend:" + instance.replace(":", "%3A") + ":" + device.replace(":", "%3A"))
            || !(pairing.opt("kind") instanceof String kind) || !kind.matches("ha|server")
            || !(pairing.opt("token") instanceof String token) || !token.matches("[A-Za-z0-9._~-]{24,512}")
            || !(pairing.opt("url") instanceof String address)) return false;
        if (pairing.has("lan")) {
            return Boolean.TRUE.equals(pairing.opt("lan")) && kind.equals("ha") && isLANBase.test(address)
                && token.matches("lmd1\\.[a-f0-9]{32}\\.[a-f0-9]{64}");
        }
        URI url = URI.create(address);
        return !token.regionMatches(true, 0, "lmi1.", 0, 5) && !token.regionMatches(true, 0, "lmd1.", 0, 5)
            && "https".equals(url.getScheme()) && url.getHost() != null && url.getUserInfo() == null
            && url.getQuery() == null && url.getFragment() == null && url.getPort() != 0 && url.getPort() <= 65535;
    }

    private static String authorizedVIN(JSONArray rows, String vehicle, long now) {
        if (rows == null) return null;
        HashSet<String> ids = new HashSet<>(), vins = new HashSet<>();
        String selected = null;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null || !(row.opt("id") instanceof String id) || id.isEmpty() || !id.equals(id.trim())
                || !ids.add(id) || !(row.opt("vin") instanceof String vin) || vin.trim().isEmpty()
                || !vins.add(vin.trim().toUpperCase(Locale.ROOT))) return null;
            if (!vehicle.equals(id)) continue;
            if (!vin.matches(VIN) || !(row.opt("backendAccess") instanceof JSONObject access)
                || !Boolean.FALSE.equals(access.opt("historyOnly")) || !(row.opt("shared") instanceof Boolean shared)
                || !(row.opt("boundOwner") instanceof Boolean owner) || owner.equals(shared)
                || (shared || row.has("shareExpiresAt")) && !current(row.opt("shareExpiresAt"), now)) return null;
            selected = vin;
        }
        return selected;
    }

    private static boolean current(Object expiry, long now) {
        return expiry instanceof Number time && time.longValue() == time.doubleValue()
            && time.longValue() <= 9_007_199_254_740_991L && (time.longValue() == 0 || time.longValue() > now);
    }
}
