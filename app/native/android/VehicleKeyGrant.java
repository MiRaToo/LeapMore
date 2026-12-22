package com.leapmore.app;

import org.json.JSONObject;

// Evaluate only the existing, locally stored direct session. The service pairing
// has a separate device identifier and is never a substitute for this grant.
final class VehicleKeyGrant {
    private VehicleKeyGrant() {}

    // Zero means no deadline; -1 denies access.
    static long grantUntil(JSONObject session, String account, String device, String vin, boolean shared, long now) {
        try {
            if (session.has("instanceId") || session.has("accountScope") || !device.equals(session.opt("deviceId")) ||
                !account.equals(session.getJSONObject("account").opt("userId"))) return -1;
            var vehicles = session.getJSONArray("vehicles");
            JSONObject vehicle = null;
            for (int index = 0; index < vehicles.length(); index++) {
                var candidate = vehicles.getJSONObject(index);
                if (!vin.equals(candidate.opt("vin"))) continue;
                if (vehicle != null) return -1;
                vehicle = candidate;
            }
            if (vehicle == null) return -1;
            if (!shared) return Boolean.TRUE.equals(vehicle.opt("boundOwner")) &&
                (!vehicle.has("shared") || Boolean.FALSE.equals(vehicle.opt("shared"))) ? 0 : -1;
            if (!Boolean.TRUE.equals(vehicle.opt("shared")) || !Boolean.FALSE.equals(vehicle.opt("boundOwner"))
                || !(vehicle.opt("shareExpiresAt") instanceof Number expiry)) return -1;
            long until = expiry.longValue();
            if (until != expiry.doubleValue() || until > 9_007_199_254_740_991L || (until != 0 && until <= now)) return -1;
            var rights = vehicle.getJSONArray("commandRights");
            for (int i = 0; i < rights.length(); i++) if ("110".equals(rights.opt(i))) return until;
        } catch (Exception ignored) { /* A missing or replaced account cannot use this key. */ }
        return -1;
    }
}
