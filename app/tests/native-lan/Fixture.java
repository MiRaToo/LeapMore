package com.leapmore.app;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import okhttp3.*;
import okio.Buffer;
import org.json.JSONArray;
import org.json.JSONObject;

final class LeapVaultPlugin {
    static String session;
    static String ha;
    static int reads;
    static String stored(android.content.Context context, String key) {
        if (key.equals("leapmore-backend")) return session;
        if (!key.equals("ha-credential")) throw new AssertionError();
        reads++;
        return ha;
    }
    static void store(android.content.Context context, String key, String value) { throw new AssertionError(); }
}

public class Fixture {
    static final BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    static String mockHTTPS;

    // The recorder and widget HTTPS path uses HttpsURLConnection instead of OkHttp.
    static final class SecurePost extends javax.net.ssl.HttpsURLConnection {
        final ByteArrayOutputStream body = new ByteArrayOutputStream();
        final JSONObject headers = new JSONObject();
        JSONObject reply;
        SecurePost(java.net.URL url) { super(url); }
        public void connect() { throw new AssertionError(); }
        public void disconnect() {}
        public boolean usingProxy() { return false; }
        public String getCipherSuite() { throw new AssertionError(); }
        public java.security.cert.Certificate[] getServerCertificates() { throw new AssertionError(); }
        public java.security.cert.Certificate[] getLocalCertificates() { throw new AssertionError(); }
        public void setRequestProperty(String name, String value) { headers.put(name, value); }
        public ByteArrayOutputStream getOutputStream() { return body; }
        public int getResponseCode() throws IOException {
            if (getInstanceFollowRedirects() || getUseCaches()) throw new AssertionError();
            System.out.println(new JSONObject().put("post", new JSONObject().put("url", url.toString())
                .put("method", getRequestMethod()).put("headers", headers).put("body", body.toString(StandardCharsets.UTF_8))));
            reply = new JSONObject(input.readLine());
            return reply.getInt("status");
        }
        public ByteArrayInputStream getInputStream() {
            return new ByteArrayInputStream(reply.getString("body").getBytes(StandardCharsets.UTF_8));
        }
        public ByteArrayInputStream getErrorStream() { return getInputStream(); }
    }

    // A synthetic OkHttp application interceptor: the real client and request are
    // constructed, but the chain is never allowed to reach a physical interface.
    static Response post(Interceptor.Chain chain) throws IOException {
        Request request = chain.request();
        Buffer data = new Buffer();
        if (request.body() != null) request.body().writeTo(data);
        JSONObject headers = new JSONObject(request.headers().toMultimap());
        if (headers.has("Authorization") || headers.has("Cookie")) throw new AssertionError();
        if (request.body() != null) headers.put("Content-Type", request.body().contentType().toString());
        System.out.println(new JSONObject().put("post", new JSONObject().put("url", request.url().toString())
            .put("method", request.method()).put("headers", headers).put("body", data.readUtf8())));
        JSONObject reply = new JSONObject(input.readLine());
        Response.Builder result = new Response.Builder();
        if (reply.has("allow")) result.header("Allow", reply.getString("allow"));
        if (reply.has("date")) result.header("Date", reply.getString("date"));
        return result.request(request).code(reply.getInt("status")).protocol(Protocol.HTTP_1_1)
            .message("synthetic").body(ResponseBody.create(reply.getString("body"), MediaType.get("application/json"))).build();
    }
    public static void main(String[] args) throws Exception {
        // A damaged credential must never leave through the legacy HTTPS sender.
        java.net.URL.setURLStreamHandlerFactory(protocol -> "https".equals(protocol) ? new java.net.URLStreamHandler() {
            protected java.net.URLConnection openConnection(java.net.URL url) {
                if (mockHTTPS == null || !url.toString().startsWith(mockHTTPS + "/api/")) throw new AssertionError("unexpected HTTPS");
                return new SecurePost(url);
            }
        } : null);
        while (true) {
            String line = input.readLine();
            if (line == null) return;
            JSONObject item = new JSONObject(line);
            if (item.has("phone")) {
                System.out.println(PhoneFixture.dispatch(item));
                continue;
            }
            LeapVaultPlugin.session = item.getJSONObject("connection").toString();
            LeapVaultPlugin.ha = item.optString("haCredential", null);
            mockHTTPS = item.optBoolean("mockHTTPS") ? item.getJSONObject("connection").getString("url") : null;
            LeapVaultPlugin.reads = 0;
            JSONArray target = item.getJSONArray("target");
            String output;
            try {
                if (item.optBoolean("probe")) {
                    BackendTransport.probeLAN(item.getJSONObject("connection").getString("url"));
                    output = "{\"reachable\":true}";
                } else if (item.has("bridge")) {
                    output = BackendTransport.lanPost(item.getJSONObject("connection").getString("url"),
                        item.getString("bridge"), 10000);
                } else if (item.optBoolean("phoneBackend")) {
                    JSONObject request = item.getJSONObject("request");
                    JSONObject params = request.getJSONObject("params"), reply;
                    if (request.getString("operation").equals("bluetooth/authorize")) {
                        long now = System.currentTimeMillis();
                        JSONObject previous = new JSONObject(LeapVaultPlugin.session).put("studioToken", item.getString("previousStudioToken"));
                        var pair = PairedKeyGrant.paired(previous, target.getString(0), target.getString(1), target.getString(2), now);
                        if (!pair.sameGrant(item.getJSONObject("connection"), now)) throw new AssertionError("PAT rotation changed the grant");
                        if (pair.sameGrant(previous.put("token", "changed-fixture-device-token"), now)) throw new AssertionError("device changed");
                        var pending = new PairedKeyGrant.Pending(pair, java.util.UUID.randomUUID().toString(), "continue",
                            params.getString("request_id"), now);
                        pending.validate(now);
                        reply = BackendTransport.phoneContinuation(null, pending, params.getString("grant_id"));
                    } else {
                        reply = BackendTransport.phoneRequest(null, target.getString(0), target.getString(1),
                            target.getString(2), request.getString("operation").equals("bluetooth/complete"), params);
                    }
                    output = new JSONObject().put("result", reply).toString();
                } else if (item.optBoolean("recorder")) {
                    JSONObject state = BackendTransport.state(null, target.getString(0), item.getJSONObject("connection").getString("deviceId"),
                        target.getString(1), target.getString(2), true);
                    output = new JSONObject().put("result", state).toString();
                } else {
                    output = BackendTransport.quick(null, target.toString(), item.getJSONObject("request").toString(),
                        android.os.SystemClock.elapsedRealtime() + 10000);
                }
            } catch (Exception failure) {
                output = new JSONObject().put("error", new JSONObject().put("code", failure.getMessage())).toString();
            }
            System.out.println(new JSONObject().put("output", output).put("reads", LeapVaultPlugin.reads));
        }
    }
}
