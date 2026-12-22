package com.leapmore.app;

import static org.junit.Assert.*;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** Pure host policy and response projections. No device, key store or connection. */
public final class QuickAccessTest {
    private static final String VIN = "FIXTUREVIN0000002", ID = "vehicle-2", PROFILE = "backend:instance%3Aone:phone";
    // Independent JavaScript SHA-256 fixtures for [account, vin] and account + newline + vin.
    private static final String CLOUD = "9b63b8df862d13332f3cc339c2ee6553a70162da4b8e399bf06f0f389f294189";
    private static final String PAIRED = "35eacbac008150dca41978738f2e62051ebbbc26a8c2f2d285e412f596d8b53d";
    private static final String STATE = "state-identity:3a2a4c13916b38b617cf45d0a5567f273a6ca65cf4bbb6b02b0fbae4592b6fa5";
    private static String target(String profile) {
        return new JSONArray().put(profile).put(ID).put(VIN).toString();
    }
    private static JSONObject car() throws Exception {
        return new JSONObject().put("id", ID).put("vin", VIN).put("model", "C10").put("year", 2025)
            .put("commandRights", new JSONArray().put("110")).put("nickname", "private")
            .put("grants", new JSONObject().put("control", true).put("location", true).put("mileage", true).put("token", "private"))
            .put("hvac", new JSONObject().put("fan", new JSONObject().put("min", 1).put("max", 8).put("debug", "private")))
            .put("account", "private");
    }
    private static JSONObject state() throws Exception {
        return new JSONObject().put("vehicleId", ID).put("updatedAt", 100).put("reportedAt", 99)
            .put("controlAllowed", true).put("locationAllowed", true).put("mileageAllowed", true)
            .put("freshness", "fresh").put("charging", "unplugged").put("tirePressureKpa", new JSONArray())
            .put("locked", false).put("latitude", 20).put("longitude", 30).put("odometer", 123)
            .put("seatLevels", new JSONObject().put("rearLeft", new JSONObject().put("heat", 2).put("extra", "private"))
                .put("other", "private")).put("provider", "private");
    }
    private static Object result(String operation, Object raw) throws Exception {
        return BackendTransport.quickResult(operation, raw, ID, VIN, "current");
    }
    private interface Check { void run() throws Exception; }
    private static void rejects(Check action) {
        try { action.run(); fail("invalid target or result accepted"); }
        catch (Exception expected) { }
    }

    @Test public void webViewExposesOnlyTheBoundTransport() throws Exception {
        Class<?> cloud = DirectQuickControl.CloudHost.class, paired = DirectQuickControl.PairedHost.class;
        Class<?> demo = DirectQuickControl.Host.class;
        for (Class<?> host : new Class<?>[]{cloud, paired}) {
            assertNotNull(host.getMethod("vault", String.class));
            assertNotNull(host.getMethod("input"));
            assertNotNull(host.getMethod("finish", String.class, String.class));
        }
        assertNotNull(paired.getMethod("backend", String.class));
        assertNotNull(cloud.getMethod("http", String.class));
        rejects(() -> demo.getMethod("vault", String.class));
        rejects(() -> cloud.getMethod("backend", String.class));
        rejects(() -> paired.getMethod("http", String.class));
        rejects(() -> paired.getMethod("credentials", String.class, String.class));
        rejects(() -> paired.getMethod("session", String.class, String.class));
    }

    @Test public void eachInvocationHasOneTransportAndOnePin() throws Exception {
        for (boolean widget : new boolean[]{true, false}) {
            String prefix = widget ? "widget-control:pin:" : "shortcut-control:pin:";
            String opposite = widget ? "shortcut-control:pin:" : "widget-control:pin:";
            QuickAccess cloud = new QuickAccess(target("cloud:owner"), widget, false);
            QuickAccess paired = new QuickAccess(target(PROFILE), widget, false);
            QuickAccess demo = new QuickAccess(target("demo"), widget, false);
            assertTrue(cloud.cloud && !cloud.paired && paired.paired && !paired.cloud);
            assertFalse(demo.paired || demo.cloud);
            assertTrue(cloud.permits("leapmotor-session") && cloud.permits(STATE));
            assertFalse(paired.permits("leapmotor-session") || paired.permits(STATE));
            assertTrue(cloud.permits(prefix + CLOUD) && paired.permits(prefix + PAIRED));
            assertFalse(cloud.permits(prefix + PAIRED) || paired.permits(prefix + CLOUD));
            assertFalse(cloud.permits(opposite + CLOUD) || paired.permits(opposite + PAIRED));
            for (QuickAccess target : new QuickAccess[] {cloud, paired, demo}) {
                for (String key : new String[]{"ha-credential","leapmore-backend","native-bluetooth-key",
                    "remote-control:pin:" + PAIRED, prefix + "500b7c029c8128af1bf09a898f5d7d768cf291435bfee11d35267ce1975c746e"})
                    assertFalse(target.permits(key));
            }
            assertFalse(demo.permits(prefix + PAIRED) || demo.permits("leapmotor-session"));
        }
        for (String profile : new String[]{"", "other", "cloud:", "backend:", "backend:owner:phone:other"})
            rejects(() -> new QuickAccess(target(profile), false, false));
        rejects(() -> new QuickAccess(target(PROFILE), false, true));
        String preset = new JSONArray(target(PROFILE)).put("preset").toString();
        assertTrue(new QuickAccess(preset, false, true).paired);
        rejects(() -> new QuickAccess(preset, true, true));
    }

    @Test public void directRenewalIsBoundToDeviceAccountAndVehicle() throws Exception {
        QuickAccess cloud = new QuickAccess(target("cloud:owner"), false, false);
        JSONObject login = new JSONObject().put("account", new JSONObject().put("userId", "owner"))
            .put("deviceId", "phone").put("vehicles", new JSONArray().put(car()));
        String previous = login.toString();
        assertTrue(cloud.acceptsUpdate(previous, login.put("car", new JSONObject()).toString()));
        assertFalse(new QuickAccess(target(PROFILE), false, false).acceptsUpdate(previous, previous));
        assertFalse(cloud.acceptsUpdate(previous, new JSONObject(previous).put("deviceId", "other").toString()));
        assertFalse(cloud.acceptsUpdate(previous, new JSONObject(previous).put("accountScope", PROFILE).toString()));
        assertFalse(cloud.acceptsUpdate(previous, previous.replace("owner", "other")));
        assertFalse(cloud.acceptsUpdate(previous, previous.replace(VIN, "OTHER")));
        assertFalse(cloud.acceptsUpdate(previous, login.put("vehicles", new JSONArray().put(car()).put(car())).toString()));
    }

    @Test public void onlyTheCurrentCarAndControlFieldsReachTheWorker() throws Exception {
        JSONArray cars = (JSONArray) result("vehicles", new JSONArray().put(car().put("id", "other")).put(car()));
        assertEquals(1, cars.length());
        assertFalse(cars.toString().contains("private"));
        assertEquals(8, cars.getJSONObject(0).getJSONObject("hvac").getJSONObject("fan").getInt("max"));
        JSONObject report = (JSONObject) result("state", state());
        assertFalse(report.toString().contains("private"));
        assertFalse(report.has("latitude") || report.has("longitude") || report.has("odometer"));
        assertFalse(report.getBoolean("mileageAllowed") || report.getBoolean("locationAllowed"));
        assertEquals(2, report.getJSONObject("seatLevels").getJSONObject("rearLeft").getInt("heat"));
        JSONObject receipt = new JSONObject().put("msgId", "current").put("vehicleId", ID).put("vin", VIN)
            .put("before", state()).put("commandId", 110).put("sentAt", 103).put("token", "private");
        JSONObject filtered = (JSONObject) result("control/submit", receipt);
        assertFalse(filtered.toString().contains("private"));
        assertEquals(6, filtered.length());
        assertEquals("confirmed", result("control/status", "confirmed"));
        rejects(() -> result("vehicles", new JSONArray().put(car()).put(car().put("vin", "other"))));
        rejects(() -> result("vehicles", new JSONArray().put(car().put("shared", true))));
        rejects(() -> result("vehicles", new JSONArray().put(car().put("grants", new JSONObject().put("control", false)))));
        rejects(() -> result("state", state().put("vin", "other")));
        rejects(() -> result("state", state().put("climateTempC", new JSONObject().put("token", "private"))));
        rejects(() -> result("control/submit", receipt.put("before", state().put("vehicleId", "other"))));
        rejects(() -> result("control/submit", receipt.put("before", state()).put("msgId", "old")));
        rejects(() -> result("control/status", new JSONObject().put("status", "confirmed")));
        rejects(() -> result("login", new JSONObject()));
    }
}
