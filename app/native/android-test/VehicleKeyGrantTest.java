package com.leapmore.app;

import static org.junit.Assert.assertEquals;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class VehicleKeyGrantTest {
    private static final long NOW = 1_800_000_000_000L;

    private static JSONObject session(JSONObject vehicle) throws Exception {
        return new JSONObject().put("account", new JSONObject().put("userId", "driver"))
            .put("deviceId", "phone").put("vehicles", new JSONArray().put(vehicle));
    }

    private static long access(JSONObject session, boolean shared) {
        return VehicleKeyGrant.grantUntil(session, "driver", "phone", "test-vin", shared, NOW);
    }

    @Test public void sharedDriverRequiresCurrentDoorAccess() throws Exception {
        var vehicle = new JSONObject().put("vin", "test-vin").put("boundOwner", false).put("shared", true)
            .put("commandRights", new JSONArray().put("110"));
        var session = session(vehicle);
        assertEquals(-1, access(session, true));
        vehicle.put("shareExpiresAt", NOW + 1);
        assertEquals(NOW + 1, access(session, true));
        assertEquals(-1, access(session, false));
        vehicle.put("shareExpiresAt", NOW);
        assertEquals(-1, access(session, true));
        vehicle.put("shareExpiresAt", 0);
        assertEquals(0, access(session, true));
        vehicle.put("commandRights", new JSONArray().put("170"));
        assertEquals(-1, access(session, true));
        session.put("vehicles", new JSONArray());
        assertEquals(-1, access(session, true));
    }

    @Test public void ownerAndSharedEnrollmentsDoNotTransfer() throws Exception {
        var vehicle = new JSONObject().put("vin", "test-vin").put("boundOwner", true).put("shared", false);
        var session = session(vehicle);
        assertEquals(0, access(session, false));
        assertEquals(-1, access(session, true));
        vehicle.put("boundOwner", false).put("shared", true).put("shareExpiresAt", 0)
            .put("commandRights", new JSONArray().put("110"));
        assertEquals(-1, access(session, false));
        assertEquals(0, access(session, true));
        assertEquals(-1, VehicleKeyGrant.grantUntil(session, "other", "phone", "test-vin", true, NOW));
        assertEquals(-1, VehicleKeyGrant.grantUntil(session, "driver", "other", "test-vin", true, NOW));
        assertEquals(-1, VehicleKeyGrant.grantUntil(session, "driver", "phone", "other", true, NOW));
    }

    @Test public void backendPairingAndAmbiguousRecordsNeverGrantADirectKey() throws Exception {
        var car = new JSONObject().put("vin", "test-vin").put("boundOwner", true);
        assertEquals(0, access(session(car), false));
        for (String kind : new String[]{"ha", "server"}) {
            var paired = session(car).put("kind", kind).put("accountScope", "backend:service:phone").put("instanceId", "service");
            assertEquals(-1, access(paired, false));
            paired.remove("account");
            assertEquals(-1, access(paired, false));
        }
        var duplicate = session(car);
        duplicate.getJSONArray("vehicles").put(car);
        assertEquals(-1, access(duplicate, false));
        assertEquals(-1, access(session(car.put("boundOwner", "true")), false));
        car.put("boundOwner", false).put("shared", true).put("commandRights", new JSONArray().put("110"));
        for (Number until : new Number[]{NOW + 0.5, -1L, Long.MAX_VALUE})
            assertEquals(-1, access(session(car.put("shareExpiresAt", until)), true));
    }
}
