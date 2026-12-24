package com.leapmore.app;

import static org.junit.Assert.*;

import com.leapmore.app.VehicleKeyConnection.Credential;
import com.leapmore.app.VehicleKeyProtocol.Zone;
import org.json.JSONException;
import org.junit.Test;

// Serialization and lifecycle flags only. No signing, certificate validation, vault, or radio.
public class VehicleKeyMigrationTest {
    @Test public void allExistingModesRemainPausedAcrossRestartAndLateAcknowledgements() throws Exception {
        boolean[] choices = {false, true};
        for (boolean unlock : choices) for (boolean lock : choices)
            for (Zone zone : Zone.values()) for (boolean pending : choices) {
                var original = new Credential("test-vin", "test-user", "original-phone", "",
                    "", "private-placeholder", "", "", true, 9, unlock, lock, 0L, pending, 0, zone, Zone.DEFAULT, false);
                var legacy = original.encode();
                legacy.remove("paused");
                var direct = Credential.decode(legacy);
                // Manual-only users still wait for the vehicle. Automatic locking is a separate setting.
                assertTrue(direct.waitForVehicle());
                assertEquals(!pending && (unlock || lock), direct.restoreOnRestart());
                assertFalse(direct.authenticated(zone, false, null).restoreOnRestart());
                assertEquals(unlock, direct.autoUnlock());
                assertEquals(lock, direct.autoLock());
                var restored = Credential.decode(direct.pause().encode());
                assertEquals(original.pause(), restored);
                assertFalse(restored.waitForVehicle());
                assertFalse(restored.restoreOnRestart());
                assertFalse(restored.withMinor(8).withZone(Zone.NEAR).confirmed(Zone.NEAR).waitForVehicle());
                assertTrue(restored.status().getBoolean("paused"));
                for (String field : new String[] {"enabled", "pending", "zonePending"})
                    assertFalse(restored.status().getBoolean(field));
                assertFalse(restored.status().toString().contains("private-placeholder"));
                assertThrows(JSONException.class, () -> Credential.decode(restored.encode().put("paused", "false")));
            }
    }
}
