package com.leapmore.app;

import static org.junit.Assert.assertEquals;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

// Synthetic metadata only. Never instantiate a vault, credential, Bluetooth driver, or vehicle session.
public class PausedKeyStatusTest {
    private static final long NOW = 1_900_000_000_000L;
    private static final String SCOPE = "backend:example%3A1:demo%3A2";
    private static final String VIN = "TEST0000000000001", OTHER = "TEST0000000000002";
    private static final String LAN = "http://192.168.1.20:8123";
    private static final String DUMMY = "00000000000000000000000000000000";

    private static JSONObject vehicle(String id, String vin) throws Exception {
        return new JSONObject().put("id", id).put("vin", vin).put("boundOwner", true)
            .put("shared", false).put("shareExpiresAt", 0).put("commandRights", new JSONArray())
            .put("grants", new JSONObject().put("control", false))
            .put("backendAccess", new JSONObject().put("historyOnly", false).put("bluetoothStatus", false));
    }

    private static JSONObject pairing() throws Exception {
        return new JSONObject().put("kind", "server").put("url", "https://example.invalid")
            .put("instanceId", "example:1").put("deviceId", "demo:2").put("accountScope", SCOPE).put("token", DUMMY)
            .put("vehicles", new JSONArray().put(vehicle("one", OTHER)).put(vehicle("two", VIN)));
    }

    private static JSONObject target(JSONObject pairing) throws Exception {
        return pairing.getJSONArray("vehicles").getJSONObject(1);
    }

    private static JSONObject metadata() throws Exception {
        return new JSONObject().put("vin", VIN).put("paused", true).put("pending", false);
    }

    private static String check(JSONObject pairing, JSONObject saved) {
        return PausedKeyStatus.check(SCOPE, "two", pairing, LAN::equals, () -> saved, NOW);
    }

    private static void blocked(String scope, String id, JSONObject pairing) {
        assertEquals("unknown", PausedKeyStatus.check(scope, id, pairing, LAN::equals, () -> {
            throw new AssertionError("Queried local metadata before validating the pairing");
        }, NOW));
    }

    @Test public void onlyReportsSavedStateForTheSelectedVehicle() throws Exception {
        JSONObject pairing = pairing();
        assertEquals("none", check(pairing, null));
        assertEquals("none", check(pairing, metadata().put("vin", OTHER).put("pending", true)));
        assertEquals("none", check(pairing, metadata().put("vin", OTHER).put("paused", false)));
        JSONObject saved = metadata();
        String original = saved.toString();
        assertEquals("paused", check(pairing, saved));
        assertEquals(original, saved.toString());
        assertEquals("pending", check(pairing, metadata().put("pending", true)));
        assertEquals("paused", check(pairing.put("kind", "ha"), metadata()));
    }

    @Test public void rejectsAmbiguousOrUnauthenticatedPairingBeforeReadingMetadata() throws Exception {
        blocked(SCOPE, "two", null);
        blocked("backend:other:demo", "two", pairing());
        blocked(SCOPE, "missing", pairing());
        blocked(SCOPE, "", pairing());
        for (String field : new String[]{"kind", "accountScope", "instanceId", "deviceId", "token", "url", "vehicles"}) {
            JSONObject bad = pairing();
            bad.remove(field);
            blocked(SCOPE, "two", bad);
        }
        blocked(SCOPE, "two", pairing().put("deviceId", "different"));
        blocked(SCOPE, "two", pairing().put("instanceId", "different"));
        blocked(SCOPE, "two", pairing().put("token", "short"));
        blocked(SCOPE, "two", pairing().put("kind", "other"));
        blocked(SCOPE, "two", pairing().put("url", LAN));
        blocked(SCOPE, "two", pairing().put("lan", false));
        blocked(SCOPE, "two", pairing().put("token", "lmi1." + DUMMY));
        blocked(SCOPE, "two", pairing().put("token", "lmd1." + DUMMY));
    }

    @Test public void acceptsOnlyAnExistingLanDevicePairing() throws Exception {
        JSONObject lan = pairing().put("lan", true).put("kind", "ha").put("url", LAN)
            .put("token", "lmd1." + DUMMY + "." + DUMMY + DUMMY);
        assertEquals("paused", check(lan, metadata()));
        blocked(SCOPE, "two", lan.put("url", "https://example.invalid"));
        blocked(SCOPE, "two", lan.put("url", LAN).put("kind", "server"));
        blocked(SCOPE, "two", lan.put("kind", "ha").put("token", DUMMY));
    }

    @Test public void rejectsAmbiguousVehiclesAndRecordOnlyPairings() throws Exception {
        for (JSONObject extra : new JSONObject[]{vehicle("two", "TEST0000000000003"),
                vehicle("three", VIN), vehicle("three", " test0000000000001 ")}) {
            JSONObject bad = pairing();
            bad.getJSONArray("vehicles").put(extra);
            blocked(SCOPE, "two", bad);
        }
        for (String field : new String[]{"id", "vin", "shared", "boundOwner", "backendAccess"}) {
            JSONObject bad = pairing();
            target(bad).remove(field);
            blocked(SCOPE, "two", bad);
        }
        JSONObject bad = pairing();
        target(bad).put("vin", "invalid");
        blocked(SCOPE, "two", bad);
        for (Object value : new Object[]{true, "false", 0, JSONObject.NULL, null}) {
            bad = pairing();
            target(bad).getJSONObject("backendAccess").put("historyOnly", value);
            blocked(SCOPE, "two", bad);
        }
        bad = pairing();
        target(bad).put("boundOwner", false);
        blocked(SCOPE, "two", bad);
        target(bad).put("boundOwner", "true");
        blocked(SCOPE, "two", bad);
    }

    @Test public void bothSharesMustBeCurrentAndUnambiguous() throws Exception {
        JSONObject shared = pairing();
        target(shared).put("boundOwner", false).put("shared", true);
        assertEquals("paused", check(shared, metadata().put("sharedUntil", 0)));
        target(shared).put("shareExpiresAt", NOW + 1);
        assertEquals("pending", check(shared, metadata().put("sharedUntil", NOW + 1).put("pending", true)));
        for (Object invalid : new Object[]{NOW - 1, NOW, -1, 0.25, "0", true, JSONObject.NULL, 9_007_199_254_740_992L}) {
            target(shared).put("shareExpiresAt", invalid);
            blocked(SCOPE, "two", shared);
            assertEquals("unknown", check(pairing(), metadata().put("sharedUntil", invalid)));
        }
        target(shared).remove("shareExpiresAt");
        blocked(SCOPE, "two", shared);
    }

    @Test public void unreadableOrUnpausedRecordsAreNeverReportedAsSavedPausedKeys() throws Exception {
        assertEquals("unknown", PausedKeyStatus.check(SCOPE, "two", pairing(), LAN::equals,
            () -> { throw new IllegalStateException("synthetic failure"); }, NOW));
        for (String field : new String[]{"paused", "pending", "vin"}) {
            JSONObject bad = metadata();
            bad.remove(field);
            assertEquals("unknown", check(pairing(), bad));
            assertEquals("unknown", check(pairing(), metadata().put(field, "true")));
            assertEquals("unknown", check(pairing(), metadata().put(field, 1)));
        }
        assertEquals("unknown", check(pairing(), metadata().put("paused", false).put("pending", true)));
    }
}
