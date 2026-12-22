package com.leapmore.app;

import static org.junit.Assert.*;

import com.leapmore.app.VehicleKeyConnection.Credential;
import com.leapmore.app.VehicleKeyProtocol.Zone;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

// Synthetic in-memory records only. Never open the vault, instantiate a connection or validate key material.
public final class VehicleKeyHandoffTest {
    private static final long NOW = 1_900_000_000_000L;
    private static final String VIN = "TEST0000000000001", OTHER = "TEST0000000000002";
    private static final String SCOPE = "backend:home:paired-phone";

    private static Credential direct(boolean pending, Long sharedUntil) {
        return new Credential(VIN, "driver", "direct-phone", "", "", "", "", "", true, 9,
            true, true, sharedUntil, pending, VehicleKeyProtocol.ECC, Zone.FAR, Zone.DEFAULT, false);
    }

    private static JSONObject pairing(String kind, String device, String reference, String vin) throws Exception {
        JSONObject car = new JSONObject().put("id", reference).put("vin", vin)
            .put("shared", false).put("boundOwner", true).put("shareExpiresAt", 0)
            .put("backendAccess", new JSONObject().put("historyOnly", false).put("bluetoothStatus", false))
            .put("commandRights", new JSONArray()).put("grants", new JSONObject().put("control", false));
        return new JSONObject().put("kind", kind).put("url", "https://example.invalid")
            .put("instanceId", "home").put("deviceId", device).put("accountScope", "backend:home:" + device)
            .put("token", "synthetic-pairing-only-for-tests").put("vehicles", new JSONArray().put(car));
    }

    private static String diagnose(JSONObject pairing, String scope, String reference, String snapshot, long now) {
        return PausedKeyStatus.check(scope, reference, pairing, ignored -> false, () -> new JSONObject(snapshot), now);
    }

    private static void inaccessible(JSONObject pairing, String scope, String reference) {
        assertEquals("unknown", PausedKeyStatus.check(scope, reference, pairing, ignored -> false, () -> {
            throw new AssertionError("A disconnected or unauthorized caller inspected a local record");
        }, NOW));
    }

    @Test public void pauseKeepsTheOriginalConfirmationStateAcrossRestartAndRefresh() throws Exception {
        for (String kind : new String[]{"ha", "server"}) for (Long expiry : new Long[]{null, 0L, NOW + 1})
            for (boolean pending : new boolean[]{false, true}) {
                JSONObject current = pairing(kind, "paired-phone", "car", VIN);
                JSONObject legacy = direct(pending, expiry).encode();
                legacy.remove("paused");
                Credential old = Credential.decode(new JSONObject(legacy.toString()));
                assertTrue(old.waitForVehicle());
                assertEquals("unknown", diagnose(current, SCOPE, "car", legacy.toString(), NOW));

                String snapshot = old.pause().encode().toString();
                for (int refresh = 0; refresh < 2; refresh++) {
                    Credential restored = Credential.decode(new JSONObject(snapshot));
                    assertEquals(old.pause(), restored);
                    assertFalse(restored.waitForVehicle());
                    // The driver hides outstanding confirmations while paused; the local diagnostic must retain them.
                    assertFalse(restored.status().getBoolean("enabled"));
                    assertFalse(restored.status().getBoolean("pending"));
                    assertEquals(pending ? "pending" : "paused", diagnose(current, SCOPE, "car", snapshot, NOW));
                    snapshot = restored.pause().encode().toString();
                }
            }
    }

    @Test public void disconnectAndRePairRequireTheNewScopeAndVehicleReference() throws Exception {
        String snapshot = direct(false, null).pause().encode().toString();
        JSONObject first = pairing("ha", "paired-phone", "original", VIN);
        assertEquals("paused", diagnose(first, SCOPE, "original", snapshot, NOW));
        inaccessible(null, SCOPE, "original");

        JSONObject replacement = pairing("server", "new-phone", "new-car", VIN);
        String scope = replacement.getString("accountScope");
        inaccessible(replacement, SCOPE, "new-car");
        inaccessible(replacement, scope, "original");
        assertEquals("paused", diagnose(replacement, scope, "new-car", snapshot, NOW));
        JSONObject different = pairing("server", "new-phone", "new-car", OTHER);
        assertEquals("none", diagnose(different, scope, "new-car", snapshot, NOW));

        replacement.getJSONArray("vehicles").getJSONObject(0).getJSONObject("backendAccess").put("historyOnly", true);
        inaccessible(replacement, scope, "new-car");
    }

    @Test public void rePairCannotExtendAnOlderShareOrOutliveTheNewGrant() throws Exception {
        JSONObject pairing = pairing("ha", "paired-phone", "car", VIN);
        JSONObject vehicle = pairing.getJSONArray("vehicles").getJSONObject(0);
        vehicle.put("shared", true).put("boundOwner", false).put("shareExpiresAt", NOW + 2);
        String snapshot = direct(true, NOW + 1).pause().encode().toString();
        assertEquals("pending", diagnose(pairing, SCOPE, "car", snapshot, NOW));
        assertEquals("unknown", diagnose(pairing, SCOPE, "car", snapshot, NOW + 1));
        vehicle.put("shareExpiresAt", NOW);
        inaccessible(pairing, SCOPE, "car");
    }

    @Test public void evenTheOriginalDirectGrantDoesNotResumeAPausedKey() throws Exception {
        Credential saved = Credential.decode(new JSONObject(direct(false, null).pause().encode().toString()));
        JSONObject direct = new JSONObject().put("account", new JSONObject().put("userId", saved.account()))
            .put("deviceId", saved.device()).put("vehicles", new JSONArray().put(
                new JSONObject().put("vin", VIN).put("shared", false).put("boundOwner", true)));
        assertEquals(0, VehicleKeyGrant.grantUntil(direct, saved.account(), saved.device(), VIN, false, NOW));
        assertFalse(saved.waitForVehicle());
        assertFalse(saved.status().getBoolean("enabled"));
        // A fresh SMS login may issue a different identifier on the same physical phone.
        direct.put("deviceId", "new-sms-session");
        assertEquals(-1, VehicleKeyGrant.grantUntil(direct, saved.account(), saved.device(), VIN, false, NOW));
        JSONObject backend = pairing("ha", saved.device(), "car", VIN).put("account", direct.getJSONObject("account"));
        assertEquals(-1, VehicleKeyGrant.grantUntil(backend, saved.account(), saved.device(), VIN, false, NOW));
    }
}
