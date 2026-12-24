package com.leapmore.app;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

// Pure checks for the paired profile. This does not grant a direct login,
// verify a vehicle certificate or inspect the official app's data.
final class PairedKeyGrant {
    private PairedKeyGrant() {}
    // Same wire marker as app_phone_keys.py. A finite vehicle share still wins.
    static final long NO_EXPIRY = 253_402_300_799_000L;
    static boolean withinGrant(long until, Pair pair) {
        return until > 0 && until <= NO_EXPIRY && (pair.shareUntil == 0 || until <= pair.shareUntil);
    }
    static final String PROTOCOL = "paired-android-v1";

    static void check(boolean value) throws GeneralSecurityException {
        if (!value) throw new GeneralSecurityException("Invalid phone approval");
    }

    static boolean uuid(String value) {
        return value != null && value.matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}");
    }

    static long integer(JSONObject obj, String key) throws Exception {
        Object n = obj.get(key);
        check(n instanceof Long || n instanceof Integer);
        long x = ((Number)n).longValue();
        check(x >= 0 && x <= 9_007_199_254_740_991L);
        return x;
    }

    static String digest(String text) throws GeneralSecurityException {
        return digest(text.getBytes(StandardCharsets.UTF_8));
    }

    static String digest(byte[] bytes) throws GeneralSecurityException {
        byte[] result = MessageDigest.getInstance("SHA-256").digest(bytes);
        StringBuilder id = new StringBuilder(64);
        for (byte b : result) id.append(Character.forDigit((b & 255) >>> 4, 16)).append(Character.forDigit(b & 15, 16));
        return id.toString();
    }

    // Mirror diagnosticFamily and direct enrollment. This selects the initial BLE
    // calibration only. No model name confers or removes permission to request a key.
    private static final Pattern FAMILY = Pattern.compile(
        "(?:^|[^A-Z0-9])([ABCDT][0-9]{2}|S01|LAFA5(?:ULTRA)?)(?=$|[^A-Z0-9])", Pattern.CASE_INSENSITIVE);
    static boolean modernCalibration(JSONObject car) {
        for (String key : new String[]{"carType", "model"}) {
            if (!(car.opt(key) instanceof String text)) continue;
            var match = FAMILY.matcher(text);
            if (match.find()) return "C10".equalsIgnoreCase(match.group(1)) || "C16".equalsIgnoreCase(match.group(1));
        }
        return false;
    }

    record Pair(String scope, String ref, String vin, boolean shared, long shareUntil, String binding, boolean modernCar) {
        // Keep the original v1 wire labels for every model and for existing installations.
        String owner(String registration, String account) throws GeneralSecurityException {
            check(account != null && account.matches("[a-zA-Z0-9_-]{1,80}"));
            return digest("LeapMore/C10/account\n" + registration + "\n" + vin + "\n" + account);
        }
        String previous(String receipt, String registration, String account) throws Exception {
            return digest("LeapMore/C10/previous\n" + receipt + "\n" + owner(registration, account)
                + "\n" + vin + "\n" + (shared ? "shared" : "owner") + "\n" + shareUntil);
        }
        boolean sameGrant(JSONObject session, long now) {
            try { return equals(paired(session,scope,ref,vin,now)); }
            catch (Exception ignored) { return false; }
        }
        boolean sameRole(Long original) {
            return shared ? original != null && original == shareUntil : original == null;
        }
    }

    static Pair paired(JSONObject session, String scope, String requested, String vin, long now) throws Exception {
        check(scope != null && scope.matches("backend:[^:]+:[^:]+") && scope.equals(session.opt("accountScope"))
            && scope.equals("backend:" + session.getString("instanceId").replace(":", "%3A") + ":"
                    + session.getString("deviceId").replace(":", "%3A"))
            && vin != null && vin.matches("[A-HJ-NPR-Z0-9]{17}")
            && session.getString("kind").matches("ha|server")
            && session.getString("token").matches("[a-zA-Z0-9._~-]{24,512}"));
        JSONArray vehicles = session.getJSONArray("vehicles");
        JSONObject car = null;
        HashSet<String> refs = new HashSet<>(), vins = new HashSet<>();
        for (int i = 0; i < vehicles.length(); i++) {
            JSONObject row = vehicles.getJSONObject(i);
            check(row.opt("id") instanceof String && row.opt("vin") instanceof String
                && refs.add(row.getString("id")) && vins.add(row.getString("vin")));
            if (vin.equals(row.opt("vin"))) car = row;
        }
        check(car != null && !car.getString("id").isEmpty() && (requested == null || requested.equals(car.opt("id")))
            && Boolean.TRUE.equals(car.getJSONObject("grants").opt("control"))
            && Boolean.FALSE.equals(car.getJSONObject("backendAccess").opt("historyOnly"))
            && Boolean.TRUE.equals(car.getJSONObject("backendAccess").opt("bluetoothStatus"))
            && car.opt("shared") instanceof Boolean && car.opt("boundOwner") instanceof Boolean
            && car.getBoolean("shared") != car.getBoolean("boundOwner"));
        long until = integer(car, "shareExpiresAt");
        check(until == 0 || until > now);
        boolean door = false;
        JSONArray rights = car.getJSONArray("commandRights");
        for (int i = 0; i < rights.length(); i++) door |= "110".equals(rights.opt(i));
        check(door);
        return new Pair(scope, car.getString("id"), vin, car.getBoolean("shared"), until,
            digest(scope + "\n" + session.getString("kind") + "\n" + session.optBoolean("lan") + "\n"
                + session.getString("url") + "\n" + session.getString("token")), modernCalibration(car));
    }

    record Lease(String scope, String ref, String binding, String installation, String grantId,
                 long issuedAt, long validUntil) {
        boolean active(Pair pair, String phone, long now) {
            return scope.equals(pair.scope) && ref.equals(pair.ref) && binding.equals(pair.binding)
                && installation.equals(phone) && uuid(grantId) && issuedAt > 0 && issuedAt <= now + 30_000
                && now < validUntil && withinGrant(validUntil, pair);
        }
        boolean revoked(JSONObject reply) throws Exception {
            return !PROTOCOL.equals(reply.opt("delegation")) || !"allowed".equals(reply.opt("door_access"))
                || !"available".equals(reply.opt("continuation")) || !grantId.equals(reply.opt("grant_id"))
                || integer(reply, "valid_until") < validUntil;
        }
        boolean due(JSONObject status, long now) throws Exception {
            // Migrate previously time-limited approvals via signed continuation only.
            if (now < issuedAt || now >= validUntil || revoked(status)) return false;
            long next = integer(status, "valid_until");
            return next > validUntil && (next == NO_EXPIRY || validUntil - now <= 6L * 60 * 60 * 1000);
        }
        long renewalLimit(Pending attempt, JSONObject response, long now) throws Exception {
            attempt.validate(now);
            check(active(attempt.pair, installation, now) && "continue".equals(attempt.purpose)
                && "continue".equals(response.opt("purpose")) && attempt.request.equals(response.opt("request_id"))
                && grantId.equals(response.opt("grant_id")) && response.length() == 6);
            String receipt = response.getString("receipt_id");
            long expires = integer(response, "expires_at"), limit = integer(response, "valid_until");
            check(uuid(receipt) && !attempt.request.equals(receipt) && !grantId.equals(receipt)
                && expires > now && expires <= Math.min(attempt.started + 60_000, limit)
                && limit > validUntil && withinGrant(limit, attempt.pair));
            return limit;
        }
        JSONObject encode() throws org.json.JSONException {
            return new JSONObject().put("scope", scope).put("ref", ref).put("binding", binding)
                .put("installation", installation).put("grantId", grantId)
                .put("issuedAt", issuedAt).put("validUntil", validUntil);
        }
        static Lease decode(JSONObject obj) throws Exception {
            return new Lease(obj.getString("scope"),obj.getString("ref"),obj.getString("binding"),
                obj.getString("installation"), obj.getString("grantId"), integer(obj,"issuedAt"), integer(obj,"validUntil"));
        }
    }

    record Pending(Pair pair, String operation, String purpose, String request, long started) {
        void validate(long now) throws Exception {
            check(uuid(operation) && uuid(request) && !operation.equals(request)
                && ("enroll".equals(purpose) || "continue".equals(purpose)) && now >= started && now < started + 60_000);
        }
        Lease accept(JSONObject value, String receipt, String grant, long limit,
                     String registration, String installation, String account, long now) throws Exception {
            validate(now);
            check(uuid(receipt) && uuid(grant) && request.equals(value.opt("request_id")) && grant.equals(value.opt("grant_id"))
                && purpose.equals(value.opt("purpose")) && receipt.equals(value.opt("receipt_id"))
                && pair.vin.equals(value.opt("vin")) && pair.ref.equals(value.opt("vehicle_ref"))
                && Boolean.valueOf(pair.shared).equals(value.opt("shared")) && integer(value,"share_until") == pair.shareUntil
                && pair.owner(registration, account).equals(value.opt("account_tag"))
                && ("enroll".equals(purpose) == value.has("activation")));
            long expires = integer(value,"expires_at"), until = integer(value,"valid_until");
            check(now < expires && expires <= Math.min(started + 60_000, until) && until == limit);
            Lease lease = new Lease(pair.scope, pair.ref, pair.binding, installation, grant, started, until);
            check(lease.active(pair, installation, now));
            return lease;
        }
    }
}
