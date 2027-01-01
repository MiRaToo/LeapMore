package com.leapmore.app;

import android.content.Context;
import android.os.SystemClock;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Proxy;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.HttpsURLConnection;
import okhttp3.Authenticator;
import okhttp3.CookieJar;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.json.JSONArray;
import org.json.JSONObject;

/** Only native code receives the device/HA bearer. Every call is bound to one selected car. */
final class BackendTransport {
    private static final String SERVER_AUTH_HEADER = "X-LeapMore-Authorization";
    private static final Pattern STUDIO = Pattern.compile(
        "https://studio-[a-z0-9](?:[a-z0-9-]{0,54}[a-z0-9])?\\.api-inference\\.modelscope\\.net");

    private static boolean studioOrigin(JSONObject connection) {
        return connection != null && connection.opt("url") instanceof String base && STUDIO.matcher(base).matches();
    }
    private static final String[] STATE_KEYS = {
        "vehicleId", "updatedAt", "reportedAt", "recordingFallbackAt", "freshness", "soc",
        "rangeKm", "fuelPercent", "fuelRangeKm", "rangeReadings", "locked", "sentry",
        "trunkOpen", "windowOpen", "windowPercent", "sunshadeOpen", "sunshadePercent", "insideTempC",
        "outsideTempC", "tirePressureKpa", "charging", "climateOn", "climateTempC", "climateFan",
        "climateMode", "seatHeat", "seatVent", "foldedSeats", "seatLevels", "fridges",
        "steeringHeat", "mirrorHeat", "stationaryGear", "gear", "ready", "isDriving",
        "parked", "odometer", "speedKmh", "chargingPowerKw", "batteryMinTempC", "batteryHeating",
        "chargeType", "chargeStatusCode", "chargeConnectorLocked", "remainingChargeMinutes", "healthCharging", "latitude",
        "longitude", "receivedAt"
    };
    static final class Failure extends Exception {
        Failure(String code) { super(code); }
    }
    private static final Pattern LAN_TOKEN = Pattern.compile("lmd1\\.([a-f0-9]{32})\\.([a-f0-9]{64})");

    // Check the unparsed string. URL parsers may accept octal or abbreviated IP addresses.
    static boolean isLANBase(String base) {
        if (base == null || !base.startsWith("http://") || base.length() > 266) return false;
        if (base.startsWith("http://[")) {
            Matcher literal = Pattern.compile("http://\\[([0-9a-f:]{2,39})\\](?::([1-9][0-9]{0,4}))?").matcher(base);
            if (!literal.matches() || !literal.group(1).contains(":") ||
                literal.group(2) != null && Integer.parseInt(literal.group(2)) > 65535) return false;
            try {
                // A colon and the hex-only grammar above force a literal, never a DNS lookup.
                java.net.InetAddress ip = java.net.InetAddress.getByName(literal.group(1));
                return ip instanceof java.net.Inet6Address && !ip.isAnyLocalAddress() && !ip.isMulticastAddress();
            } catch (java.net.UnknownHostException invalid) { return false; }
        }
        String[] parts = base.substring(7).split(":", -1);
        if (parts.length > 2 || parts.length == 2 &&
                (!parts[1].matches("[1-9][0-9]{0,4}") || Integer.parseInt(parts[1]) > 65535)) return false;
        if (parts[0].length() > 253) return false;
        String[] labels = parts[0].split("\\.", -1);
        if (labels[labels.length - 1].matches("[a-z].*")) {
            for (String label : labels) {
                if (!label.matches("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")) return false;
            }
            return true;
        }
        if (labels.length != 4) return false;
        for (String part : labels) {
            if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255) return false;
        }
        int first = Integer.parseInt(labels[0]);
        return first > 0 && first < 224;
    }

    private static String encode(byte[] bytes) { return Base64.encodeToString(bytes, Base64.NO_WRAP); }
    private static byte[] decode(JSONObject row, String field) throws Exception {
        if (!(row.opt(field) instanceof String text)) throw new Failure("unavailable");
        byte[] data = Base64.decode(text, Base64.NO_WRAP);
        if (!text.equals(encode(data))) throw new Failure("unavailable");
        return data;
    }

    // HttpURLConnection inherits Capacitor's process-wide CookieHandler. Use an
    // independent, credential-free client only for these sealed HTTP packets.
    private static final class LANClient {
        static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES).authenticator(Authenticator.NONE).proxyAuthenticator(Authenticator.NONE)
            .proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build();
    }

    // Only fixed local diagnostics can cross the bridge. Never forward a server
    // response body, a redirect target or the message from a network exception.
    static final class LanFailure extends Exception {
        private LanFailure(String code) { super(code); }
    }

    private static Response executeLAN(Request request, int timeoutMs) throws Exception {
        OkHttpClient client = LANClient.HTTP.newBuilder().callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .connectTimeout(timeoutMs, TimeUnit.MILLISECONDS).readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
            .writeTimeout(timeoutMs, TimeUnit.MILLISECONDS).build();
        return client.newCall(request).execute();
    }

    private static Exception networkFailure(Exception error) {
        if (error instanceof LanFailure) return error;
        if (error instanceof java.io.InterruptedIOException) return new LanFailure("lan_timeout");
        if (error instanceof java.net.UnknownServiceException || error instanceof SecurityException)
            return new LanFailure("lan_denied");
        if (error instanceof java.net.SocketException) return new LanFailure("lan_connect");
        return new Failure("unavailable");
    }

    // User-requested connectivity hint only. HEAD carries no invitation, session
    // or cookies. Neither the result nor the server's clock is used for authorization.
    static void probeLAN(String base) throws Exception {
        if (!isLANBase(base)) throw new LanFailure("lan_address");
        Request request = new Request.Builder().url(base + "/api/leapmotor/lan/v1")
            .header("Cache-Control", "no-store").head().build();
        try (Response response = executeLAN(request, 6000)) {
            int status = response.code();
            if (status >= 300 && status < 400) throw new LanFailure("lan_redirect");
            boolean acceptsPost = false;
            for (String header : response.headers("Allow")) {
                for (String method : header.split(",")) {
                    if ("POST".equalsIgnoreCase(method.trim())) acceptsPost = true;
                }
            }
            if (status != 405 || !acceptsPost) throw new LanFailure(status == 404 ? "lan_endpoint" : "lan_unconfirmed");
            java.util.Date date = response.headers().getDate("Date");
            if (date != null && Math.abs(System.currentTimeMillis() - date.getTime()) > 90_000L)
                throw new LanFailure("lan_clock");
        } catch (Exception error) {
            throw networkFailure(error);
        }
    }

    static String lanPost(String base, String json, int timeoutMs) throws Exception {
        return lanPost(base, json, timeoutMs, 17 * 1024 * 1024);
    }
    private static String lanPost(String base, String json, int timeoutMs, int limit) throws Exception {
        try {
            if (!isLANBase(base) || timeoutMs <= 0 || json.length() > 160 * 1024) throw new Failure("unavailable");
            JSONObject raw = new JSONObject(json);
            if (raw.length() != 3 || !(raw.opt("id") instanceof String id) || !id.matches("[a-f0-9]{32}") ||
                decode(raw, "iv").length != 12 || decode(raw, "data").length <= 16) throw new Failure("unavailable");
            // Re-encode only the three validated fields, never arbitrary bridge input.
            byte[] packet = new JSONObject().put("id", id).put("iv", raw.getString("iv")).put("data", raw.getString("data"))
                .toString().getBytes(StandardCharsets.UTF_8);
            if (packet.length > 160 * 1024) throw new Failure("unavailable");
            Request request = new Request.Builder().url(base + "/api/leapmotor/lan/v1")
                .header("Cache-Control", "no-store").post(RequestBody.create(packet, MediaType.get("application/json"))).build();
            try (Response response = executeLAN(request, timeoutMs)) {
                int status = response.code();
                if (status >= 300 && status < 400) throw new LanFailure("lan_redirect");
                if (status == 400) throw new LanFailure("lan_rejected");
                if (status == 404 || status == 405) throw new LanFailure("lan_endpoint");
                if (status != 200 || response.body() == null || response.body().contentLength() > limit)
                    throw new Failure("unavailable");
                try (InputStream in = response.body().byteStream(); ByteArrayOutputStream data = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[8192];
                    for (int count; (count = in.read(buffer)) != -1;) {
                        if (data.size() + count > limit) throw new Failure("unavailable");
                        data.write(buffer, 0, count);
                    }
                    return data.toString("UTF-8");
                }
            }
        } catch (Exception error) {
            throw networkFailure(error);
        }
    }

    private static final class LAN {
        private final String id, iv;
        private final SecretKeySpec key;
        private final String body;

        LAN(String token, String operation, JSONObject params) throws Exception {
            Matcher parts = LAN_TOKEN.matcher(token);
            if (!parts.matches()) throw new Failure("unavailable");
            id = parts.group(1);
            String hex = parts.group(2);
            byte[] raw = new byte[32], nonce = new byte[12];
            for (int i = 0; i < raw.length; i++) raw[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
            key = new SecretKeySpec(raw, "AES");
            new SecureRandom().nextBytes(nonce);
            iv = encode(nonce);
            JSONObject plain = new JSONObject().put("ts", System.currentTimeMillis()).put("op", operation).put("params", params);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, nonce));
            cipher.updateAAD(("LeapMore/lan/v1/request/" + id).getBytes(StandardCharsets.UTF_8));
            byte[] bytes = cipher.doFinal(plain.toString().getBytes(StandardCharsets.UTF_8));
            body = new JSONObject().put("id", id).put("iv", iv).put("data", encode(bytes)).toString();
        }

        JSONObject open(String response) throws Exception {
            JSONObject packet = new JSONObject(response);
            byte[] nonce = decode(packet, "iv"), data = decode(packet, "data");
            if (packet.length() != 2 || nonce.length != 12 || iv.equals(packet.getString("iv")) || data.length <= 16)
                throw new Failure("unavailable");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, nonce));
            cipher.updateAAD(("LeapMore/lan/v1/response/" + id + "/" + iv).getBytes(StandardCharsets.UTF_8));
            JSONObject result = new JSONObject(new String(cipher.doFinal(data), StandardCharsets.UTF_8));
            if (result.length() != 1 || !result.has("result") && (result.optJSONObject("error") == null ||
                    !(result.getJSONObject("error").opt("code") instanceof String)))
                throw new Failure("unavailable");
            return result;
        }
    }
    private final Context context;
    private final String account, device, vehicle, vin;
    private final long deadline;

    private BackendTransport(Context context, String account, String device, String vehicle, String vin, long deadline) {
        this.context = context;
        this.account = account;
        this.device = device;
        this.vehicle = vehicle;
        this.vin = vin;
        this.deadline = deadline;
    }

    private JSONObject session() throws Exception {
        String raw = LeapVaultPlugin.stored(context, "leapmore-backend");
        if (raw == null || account == null || !account.startsWith("backend:") || vehicle == null ||
            vehicle.isEmpty() || vin == null || vin.isEmpty()) throw new Failure("unauthorized");
        JSONObject connection = new JSONObject(raw);
        String address = connection.getString("url");
        if (!account.equals(connection.optString("accountScope")) ||
            !account.equals("backend:" + connection.getString("instanceId").replace(":", "%3A") + ":" +
                    connection.getString("deviceId").replace(":", "%3A")) ||
            device != null && !device.equals(connection.optString("deviceId")) ||
            !connection.optString("kind").matches("ha|server") ||
            !connection.getString("token").matches("[a-zA-Z0-9._~-]{24,512}")) throw new Failure("unauthorized");
        if ("server".equals(connection.opt("kind")) && connection.has("authHeader") &&
            !SERVER_AUTH_HEADER.equals(connection.opt("authHeader"))) throw new Failure("unauthorized");
        if (connection.has("studioToken") || studioOrigin(connection)) {
            if (!studioOrigin(connection) || !"server".equals(connection.opt("kind")) || connection.has("lan") ||
                !SERVER_AUTH_HEADER.equals(connection.opt("authHeader")) || !(connection.opt("studioToken") instanceof String access) ||
                !access.matches("ms-[A-Za-z0-9._~-]{10,512}") || access.equals(connection.opt("token")))
                throw new Failure("studio_auth");
        }
        if (Boolean.TRUE.equals(connection.opt("lan"))) {
            if (!"ha".equals(connection.opt("kind")) || !(connection.opt("url") instanceof String) || !isLANBase(address) ||
                !(connection.opt("token") instanceof String token) || !LAN_TOKEN.matcher(token).matches())
                throw new Failure("unauthorized");
        } else {
            String token = connection.getString("token");
            if (connection.has("lan") || token.regionMatches(true, 0, "lmi1.", 0, 5) ||
                    token.regionMatches(true, 0, "lmd1.", 0, 5)) throw new Failure("unauthorized");
            URL url = new URL(address);
            if (!url.getProtocol().equals("https") || url.getHost().isEmpty() || url.getUserInfo() != null ||
                url.getQuery() != null || url.getRef() != null || address.contains("\\")) throw new Failure("unauthorized");
        }
        return connection;
    }

    private JSONObject match(JSONArray rows) throws Exception { return match(rows, vehicle, vin); }
    private static JSONObject match(JSONArray rows, String vehicle, String vin) throws Exception {
        JSONObject found = null;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            if (!vehicle.equals(row.opt("id"))) continue;
            if (found != null || !vin.equals(row.opt("vin"))) throw new Failure("vehicle_unavailable");
            if (row.has("shared") && !(row.opt("shared") instanceof Boolean) ||
                row.has("shareExpiresAt") && !(row.opt("shareExpiresAt") instanceof Number)) throw new Failure("forbidden");
            if (Boolean.TRUE.equals(row.opt("shared"))) {
                if (!(row.opt("shareExpiresAt") instanceof Number expiry) || expiry.longValue() != expiry.doubleValue()
                    || expiry.longValue() > 9_007_199_254_740_991L ||
                    (expiry.longValue() != 0 && expiry.longValue() <= System.currentTimeMillis())) throw new Failure("forbidden");
            }
            found = row;
        }
        if (found == null) throw new Failure("vehicle_unavailable");
        return found;
    }

    // Phone lease review must distinguish an invalid Studio credential from revoked control.
    private void requireGrant(String name) throws Failure {
        try {
            if (Boolean.TRUE.equals(match(session().getJSONArray("vehicles")).getJSONObject("grants").opt(name))) return;
        } catch (Failure e) { throw e; }
        catch (Exception ignored) { }
        throw new Failure("forbidden");
    }
    private boolean permitted(String name) {
        try { requireGrant(name); return true; }
        catch (Failure e) { return false; }
    }
    static boolean authorized(Context context, String account, String device, String vehicle, String vin) {
        return new BackendTransport(context, account, device, vehicle, vin, 0).permitted("mileage");
    }
    static boolean locationAllowed(Context context, String account, String device, String vehicle, String vin) {
        return new BackendTransport(context, account, device, vehicle, vin, 0).permitted("location");
    }
    static boolean controlAllowed(Context context, String account, String vehicle, String vin) {
        return new BackendTransport(context, account, null, vehicle, vin, 0).permitted("control");
    }

    private JSONObject post(String address, String payload, String token, JSONObject connection) throws Exception {
        boolean serverHeader = connection != null && "server".equals(connection.opt("kind")) &&
            SERVER_AUTH_HEADER.equals(connection.opt("authHeader"));
        boolean studio = serverHeader && studioOrigin(connection);
        int remaining = (int) Math.min(address.endsWith("/bluetooth/complete") ? 39_000 : 12_000,
            deadline - SystemClock.elapsedRealtime());
        if (remaining <= 0) throw new Failure("unavailable");
        HttpsURLConnection conn = (HttpsURLConnection) new URL(address).openConnection();
        try {
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("POST");
            conn.setUseCaches(false);
            conn.setConnectTimeout(remaining);
            conn.setReadTimeout(remaining);
            conn.setRequestProperty("Content-Type", token == null ?
                    "application/x-www-form-urlencoded" : "application/json");
            if (token != null) conn.setRequestProperty(serverHeader ? SERVER_AUTH_HEADER : "Authorization", "Bearer " + token);
            if (studio)
                conn.setRequestProperty("Authorization", "Bearer " + connection.getString("studioToken"));
            conn.setDoOutput(true);
            byte[] bytes = payload.getBytes("UTF-8");
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream out = conn.getOutputStream()) { out.write(bytes); }
            int status = conn.getResponseCode();
            if (status >= 300 && status < 400) throw new Failure("unavailable");
            JSONObject reply = null;
            try (InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                 ByteArrayOutputStream data = new ByteArrayOutputStream()) {
                if (in != null) {
                    byte[] buffer = new byte[8192];
                    for (int count; (count = in.read(buffer)) != -1;) {
                        if (data.size() + count > 2_000_000) throw new Failure("unavailable");
                        data.write(buffer, 0, count);
                    }
                    try { reply = new JSONObject(data.toString("UTF-8")); }
                    catch (org.json.JSONException ignored) { }
                }
            }
            if (studio) {
                JSONObject error = reply == null ? null : reply.optJSONObject("error");
                String code = error != null && error.opt("code") instanceof String value ? value : "";
                if ((status == 401 || status == 403) && !code.matches("unauthorized|forbidden|history_only"))
                    throw new Failure("studio_auth");
                if (status >= 200 && status < 300 && (reply == null ||
                        (reply.has("error") ? code.isEmpty() || reply.has("result") : reply.isNull("result"))))
                    throw new Failure("invalid_response");
            }
            checkError(reply);
            if (status == 401) throw new Failure("unauthorized");
            if (reply == null || status < 200 || status >= 300) throw new Failure("unavailable");
            return reply;
        } finally { conn.disconnect(); }
    }

    private static void checkError(JSONObject reply) throws Exception {
        if (reply != null && reply.optJSONObject("error") != null) {
            JSONObject error = reply.getJSONObject("error");
            String code = error.optString("code");
            if ("delivery_unknown".equals(code) && "bluetooth_signature".equals(error.opt("reason")))
                throw new Failure("bluetooth_signature");
            throw new Failure(code.matches("unauthorized|upstream_auth|forbidden|history_only|vehicle_unavailable|stale_state|" +
                "pin_locked|pin_unset|pin_rejected|rate_limited|invalid_format|unsupported|delivery_unknown|conflict|expired|bluetooth_address|bluetooth_not_sent|binding_mismatch") ?
                code : "unavailable");
        }
    }

    private String haAccess(String origin) throws Exception {
        String original = LeapVaultPlugin.stored(context, "ha-credential");
        if (original == null) throw new Failure("unauthorized");
        JSONObject auth = new JSONObject(original);
        if (!origin.equals(auth.optString("origin"))) throw new Failure("unauthorized");
        if (auth.optLong("expiresAt", Long.MAX_VALUE) >= System.currentTimeMillis() + 15000)
            return auth.getString("access");
        if (!auth.has("refresh") || !auth.has("client")) throw new Failure("unauthorized");
        String body = "grant_type=refresh_token&refresh_token=" + URLEncoder.encode(auth.getString("refresh"), "UTF-8")
            + "&client_id=" + URLEncoder.encode(auth.getString("client"), "UTF-8");
        JSONObject response = post(origin + "/auth/token", body, null, null);
        long ttl = response.optLong("expires_in", 0);
        if (ttl <= 0 || response.optString("access_token").isEmpty()) throw new Failure("unauthorized");
        auth.put("access", response.getString("access_token")).put("expiresAt", System.currentTimeMillis() + ttl * 1000L);
        if (response.has("refresh_token")) auth.put("refresh", response.getString("refresh_token"));
        synchronized (LeapVaultPlugin.class) {
            if (!original.equals(LeapVaultPlugin.stored(context, "ha-credential"))) throw new Failure("unauthorized");
            LeapVaultPlugin.store(context, "ha-credential", auth.toString());
        }
        return auth.getString("access");
    }

    // Only the native phone plugin calls this fixed endpoint. No URL, bearer,
    // plaintext activation or command data can be supplied by the WebView.
    private void requestVehicleValidity(JSONObject params) throws Exception {
        var access = match(session().getJSONArray("vehicles")).optJSONObject("backendAccess");
        if (access != null && "vehicle-v1".equals(access.opt("keyValidity"))) params.put("validity", "vehicle-v1");
    }

    static JSONObject phoneRequest(Context context, String account, String vehicle, String vin,
                                   boolean complete, JSONObject params) throws Exception {
        BackendTransport client = new BackendTransport(context, account, null, vehicle, vin,
            SystemClock.elapsedRealtime() + (complete ? 39_000L : 12_000L));
        client.requireGrant("control");
        if (!complete) client.requestVehicleValidity(params);
        return (JSONObject) client.request(complete ? "bluetooth/complete" : "bluetooth/status", params);
    }

    // Automatic review can only ask to continue a currently approved record.
    static JSONObject phoneContinuation(Context context, PairedKeyGrant.Pending pending, String grant) throws Exception {
        var pair = pending.pair();
        BackendTransport client = new BackendTransport(context, pair.scope(), null, pair.ref(), pair.vin(),
            SystemClock.elapsedRealtime() + 12_000L);
        if (!"continue".equals(pending.purpose())) throw new Failure("forbidden");
        client.requireGrant("control");
        var params = new JSONObject().put("vehicle_ref", pair.ref())
            .put("purpose","continue").put("request_id",pending.request()).put("grant_id",grant);
        client.requestVehicleValidity(params);
        return (JSONObject) client.request("bluetooth/authorize", params);
    }

    private Object request(String operation, JSONObject params) throws Exception {
        if (!operation.matches("vehicles|state|control/submit|control/status|bluetooth/status|bluetooth/authorize|bluetooth/complete") ||
            ("vehicles".equals(operation) ? params.length() != 0 : !vehicle.equals(params.opt("vehicle_ref"))) ||
            "control/submit".equals(operation) && !vin.equals(params.opt("vin"))) throw new Failure("forbidden");
        JSONObject connection = session();
        String base = connection.getString("url"), token = connection.getString("token");
        if (Boolean.TRUE.equals(connection.opt("lan"))) {
            JSONObject reply;
            try {
                LAN lan = new LAN(token, operation, params);
                if (!token.equals(session().getString("token"))) throw new Failure("unavailable");
                int remaining = (int) Math.min("bluetooth/complete".equals(operation) ? 39_000 : 12_000,
                    deadline - SystemClock.elapsedRealtime());
                reply = lan.open(lanPost(base, lan.body, remaining, 2_000_000));
            } catch (Exception ignored) { throw new Failure("unavailable"); }
            if (!token.equals(session().getString("token"))) throw new Failure("unauthorized");
            checkError(reply);
            return reply.get("result");
        }
        boolean ha = "ha".equals(connection.getString("kind"));
        String bearer;
        try { bearer = ha ? haAccess(base) : token; }
        catch (Failure e) {
            if ("unauthorized".equals(e.getMessage())) throw new Failure("ha_auth");
            throw e;
        }
        JSONObject body = ha ? new JSONObject().put("device_token", token).put("params", params) : params;
        JSONObject current = session();
        if (!token.equals(current.getString("token"))) throw new Failure("unauthorized");
        if (!base.equals(current.opt("url")) || !connection.getString("kind").equals(current.opt("kind")) ||
            !java.util.Objects.equals(connection.opt("authHeader"), current.opt("authHeader")) ||
            !java.util.Objects.equals(connection.opt("studioToken"), current.opt("studioToken"))) throw new Failure("unavailable");
        JSONObject result = post(base + (ha ? "/api/leapmotor/app/v1/" : "/api/v1/") + operation,
            body.toString(), bearer, connection);
        if (!token.equals(session().getString("token"))) throw new Failure("unauthorized");
        return result.get("result");
    }

    static JSONObject state(Context context, String account, String device, String vehicle, String vin, boolean refresh)
            throws Exception {
        return state(context, account, device, vehicle, vin, refresh, null);
    }
    static JSONObject state(Context context, String account, String device, String vehicle, String vin, boolean refresh, String viewId)
            throws Exception {
        try {
            BackendTransport client = new BackendTransport(context, account, device, vehicle, vin,
                    SystemClock.elapsedRealtime() + 26000);
            if (!client.permitted("mileage")) throw new Failure("forbidden");
            JSONObject grants = client.match((JSONArray) client.request("vehicles", new JSONObject())).getJSONObject("grants");
            if (!Boolean.TRUE.equals(grants.opt("mileage"))) throw new Failure("forbidden");
            JSONObject params = new JSONObject().put("vehicle_ref", vehicle).put("refresh", refresh);
            if (viewId != null) params.put("view_id", viewId);
            JSONObject payload = (JSONObject) client.request("state", params);
            if (!vehicle.equals(payload.optString("vehicleId")) || !client.permitted("mileage"))
                throw new Failure("vehicle_unavailable");
            if (!Boolean.TRUE.equals(payload.opt("mileageAllowed"))) throw new Failure("forbidden");
            JSONObject result = new JSONObject();
            for (String name : STATE_KEYS) if (payload.has(name)) result.put(name, payload.get(name));
            boolean location = Boolean.TRUE.equals(payload.opt("locationAllowed")) &&
                    Boolean.TRUE.equals(grants.opt("location")) && client.permitted("location");
            boolean control = Boolean.TRUE.equals(payload.opt("controlAllowed")) &&
                    Boolean.TRUE.equals(grants.opt("control")) && client.permitted("control");
            result.put("controlAllowed", control);
            if (!location) { result.remove("latitude"); result.remove("longitude"); }
            return result.put("mileageAllowed", true).put("locationAllowed", location);
        } catch (Failure e) { throw e; }
        catch (Exception ignored) { throw new Failure("unavailable"); }
    }

    // Only project fields consumed by the quick worker, including nested objects.
    // Neither other vehicles, location, mileage nor raw provider data enter the WebView.
    private static void copy(JSONObject src, JSONObject dest, Class<?> type, String... names) throws Exception {
        for (String name : names) {
            if (src.isNull(name)) continue;
            Object value = src.get(name);
            if (!type.isInstance(value)) throw new Failure("unavailable");
            dest.put(name, value);
        }
    }
    private static JSONArray values(JSONArray rows, Class<?> type) throws Exception {
        for (int i = 0; i < rows.length(); i++)
            if (!type.isInstance(rows.get(i)) && !(type == Number.class && rows.isNull(i))) throw new Failure("unavailable");
        return rows;
    }
    private static JSONObject quickCar(JSONObject row) throws Exception {
        JSONObject grants = row.getJSONObject("grants");
        if (!Boolean.TRUE.equals(grants.opt("control"))) throw new Failure("forbidden");
        JSONObject result = new JSONObject().put("nickname", "").put("source", "live");
        copy(row, result, String.class, "id", "vin", "model", "carType", "abilitySource");
        copy(row, result, Number.class, "year", "seatLayout", "shareExpiresAt");
        copy(row, result, Boolean.class, "shared", "boundOwner");
        copy(grants, newChild(result, "grants"), Boolean.class, "control", "location", "mileage");
        result.put("commandRights", values(row.getJSONArray("commandRights"), String.class));
        for (String name : new String[] { "abilities", "cabinEvidence" })
            if (!row.isNull(name)) result.put(name, values(row.getJSONArray(name), String.class));
        if (!row.isNull("hvac")) {
            JSONObject source = row.getJSONObject("hvac"), limits = newChild(result, "hvac");
            for (String name : new String[] { "temperature", "fan" })
                if (!source.isNull(name)) copy(source.getJSONObject(name), newChild(limits, name), Number.class, "min", "max");
        }
        return result;
    }
    private static JSONObject newChild(JSONObject row, String key) throws Exception {
        JSONObject child = new JSONObject();
        row.put(key, child);
        return child;
    }
    private static JSONObject quickState(JSONObject row, String vehicle, String vin) throws Exception {
        if (!vehicle.equals(row.opt("vehicleId")) || (row.has("vin") && !vin.equals(row.opt("vin"))))
            throw new Failure("vehicle_unavailable");
        if (!(row.opt("locationAllowed") instanceof Boolean) || !(row.opt("mileageAllowed") instanceof Boolean))
            throw new Failure("unavailable");
        JSONObject result = new JSONObject().put("locationAllowed", false).put("mileageAllowed", false);
        copy(row, result, String.class, "vehicleId", "freshness", "charging", "climateMode");
        copy(row, result, Number.class, "updatedAt", "receivedAt", "reportedAt", "recordingFallbackAt",
            "speedKmh", "climateTempC", "climateFan", "seatHeat", "seatVent");
        copy(row, result, Boolean.class, "controlAllowed", "climateOn", "isDriving", "stationaryGear",
            "locked", "trunkOpen", "steeringHeat", "mirrorHeat");
        result.put("tirePressureKpa", values(row.getJSONArray("tirePressureKpa"), Number.class));
        if (!row.isNull("seatLevels")) {
            JSONObject source = row.getJSONObject("seatLevels"), seats = newChild(result, "seatLevels");
            for (String name : new String[] { "driver", "copilot", "rearLeft", "rearRight", "thirdLeft", "thirdRight" })
                if (!source.isNull(name)) copy(source.getJSONObject(name), newChild(seats, name), Number.class, "heat", "vent");
        }
        return result;
    }
    static Object quickResult(String operation, Object value, String vehicle, String vin, String requestId) throws Exception {
        switch (operation) {
            case "vehicles": return new JSONArray().put(quickCar(match((JSONArray) value, vehicle, vin)));
            case "state": return quickState((JSONObject) value, vehicle, vin);
            case "control/submit":
                JSONObject row = (JSONObject) value;
                if (requestId == null || !requestId.equals(row.opt("msgId")) || !vehicle.equals(row.opt("vehicleId")) ||
                    !vin.equals(row.opt("vin")) || !(row.opt("sentAt") instanceof Number) || !(row.opt("commandId") instanceof Number))
                    throw new Failure("unavailable");
                JSONObject result = new JSONObject().put("msgId", requestId).put("vehicleId", vehicle).put("vin", vin);
                copy(row, result, Number.class, "sentAt", "commandId");
                try { return result.put("before", quickState(row.getJSONObject("before"), vehicle, vin)); }
                catch (Exception ignored) { throw new Failure("unavailable"); }
            case "control/status":
                if (value instanceof String status && status.matches("confirmed|pending|failed")) return status;
                throw new Failure("unavailable");
            default: throw new Failure("forbidden");
        }
    }

    static String quick(Context context, String target, String raw, long deadline) {
        try {
            JSONArray parts = new JSONArray(target);
            if (parts.length() < 3 || parts.length() > 4 || !parts.getString(0).startsWith("backend:"))
                throw new Failure("forbidden");
            BackendTransport client = new BackendTransport(context, parts.getString(0), null, parts.getString(1),
                    parts.getString(2), deadline);
            if (!client.permitted("control")) throw new Failure("forbidden");
            JSONObject req = new JSONObject(raw);
            String operation = req.getString("operation");
            if (!operation.matches("vehicles|state|control/submit|control/status")) throw new Failure("forbidden");
            JSONObject params = req.getJSONObject("params");
            Object value = client.request(operation, params);
            if (!client.permitted("control")) throw new Failure("forbidden");
            Object filtered = quickResult(operation, value, client.vehicle, client.vin, params.optString("request_id", null));
            return new JSONObject().put("result", filtered).toString();
        } catch (Failure e) { return "{\"error\":{\"code\":\"" + e.getMessage() + "\"}}"; }
        catch (Exception ignored) { return ""; }
    }
}
