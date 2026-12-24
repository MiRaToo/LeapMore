package com.leapmore.app;

import static org.junit.Assert.*;

import com.leapmore.app.VehicleKeyConnection.Credential;
import com.leapmore.app.VehicleKeyProtocol.Zone;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** Tests only synthetic metadata. No vault, Bluetooth adapter, login or real phone is required. */
public class PairedKeyGrantTest {
    static final String VIN = "TEST0000000000001", REF = "mock-car", SCOPE = "backend:local:paired";
    static final long NOW = 1_900_000_000_000L;
    static final String ID = UUID.randomUUID().toString();

    private static JSONObject session() throws Exception {
        var vehicle = new JSONObject().put("vin",VIN).put("id",REF).put("carType","C10")
            .put("shared",true).put("boundOwner",false).put("shareExpiresAt",0)
            .put("commandRights",new JSONArray().put("110"))
            .put("grants",new JSONObject().put("control",true))
            .put("backendAccess",new JSONObject().put("historyOnly",false).put("bluetoothStatus",true));
        return new JSONObject().put("kind","server").put("url","https://studio.invalid")
            .put("instanceId","local").put("deviceId","paired").put("accountScope",SCOPE)
            .put("token","mock-device-token-for-offline-tests").put("vehicles",new JSONArray().put(vehicle));
    }

    private static PairedKeyGrant.Pair pair() throws Exception {
        return PairedKeyGrant.paired(session(),SCOPE,REF,VIN,NOW);
    }

    private static PairedKeyGrant.Lease grant(long deadline) throws Exception {
        return new PairedKeyGrant.Lease(SCOPE,REF,pair().binding(),"this-installation",ID,NOW,deadline);
    }

    @Test public void preserveDirectBindingAndSettingsAcrossPauseAndRenewal() throws Exception {
        for (boolean pending : new boolean[]{true,false}) for (Zone zone : Zone.values()) {
            var direct = new Credential(VIN,"original-account","original-installation","mock-address","mock-public",
                "mock-card","mock-text","mock-proof",true,9,true,false,0L,pending,0,zone,Zone.DEFAULT,false);
            var current = direct.withLease(grant(NOW + 10_000));
            assertEquals(SCOPE,current.visibleAccount());
            var next = current.withLease(grant(NOW + 60_000));
            assertEquals(direct,next.withLease(null));
            assertEquals(next, Credential.decode(new JSONObject(next.encode().toString())));
            assertEquals(next.pause(), Credential.decode(new JSONObject(next.pause().encode().toString())));
            assertFalse(next.pause().waitForVehicle());
            assertTrue(next.waitForVehicle());
            assertEquals(pending,next.status().getBoolean("pending"));
            assertFalse(next.pause().status().getBoolean("pending"));
            assertFalse(next.pause().status().has("grantId"));
            assertFalse(next.pause().status().has("validUntil"));
            assertEquals(next.lease(),next.withZone(Zone.NEAR).confirmed(Zone.NEAR).lease());
            assertFalse(next.confirmed(zone).pending());
            assertEquals(SCOPE,next.status().getString("accountId"));
            for (String value : new String[]{"original-","mock-public","mock-card","mock-text","mock-proof","mock-address"})
                assertFalse(next.status().toString().contains(value));
        }
    }

    @Test public void reconnectCredentialRequiresIdenticalAuthorizationEvenWhenTheVinIsTheSame() throws Exception {
        var lease = grant(NOW + 30_000);
        var approved = new Credential(VIN,"original-account","original-installation","mock-address","mock-public",
            "mock-card","mock-text","mock-proof",true,9,false,false,0L,true,0,Zone.FAR,Zone.DEFAULT,false,lease);
        var active = approved.advertised(9).authenticated(Zone.FAR, true, "abcd");
        assertEquals("abcd", active.withLease(grant(NOW+60_000)).reconnectToken());
        var different = new PairedKeyGrant.Lease(SCOPE,REF,pair().binding(),lease.installation(),
            UUID.randomUUID().toString(),NOW,NOW + 60_000);
        assertNull(active.withLease(different).reconnectToken());
        assertNull(active.withLease(null).reconnectToken());
        var retry = Credential.decode(active.authenticated(Zone.FAR, false, "abcd").encode());
        assertEquals(lease, retry.lease());
        assertTrue(retry.status().getBoolean("configurationPending"));
        assertTrue(retry.status().getBoolean("enabled"));
        assertFalse(retry.waitForVehicle());
        assertNull(retry.reconnectToken());
        assertEquals(active.withoutReconnect(), retry.confirmed(Zone.FAR));
    }

    @Test public void allModelsUseTheSameGrantChecksAndDirectCalibration() throws Exception {
        for (String name : new String[]{"C01", "C10", "C11", "C16", "T03", "A10", "B01", "S01", "future", ""}) {
            var data = session();
            data.getJSONArray("vehicles").getJSONObject(0).put("carType",name).put("model",name);
            var selected = PairedKeyGrant.paired(data,SCOPE,REF,VIN,NOW);
            assertEquals(name.equals("C10") || name.equals("C16"),selected.modernCar());
            data.getJSONArray("vehicles").getJSONObject(0).put("commandRights",new JSONArray());
            assertFalse(selected.sameGrant(data,NOW));
        }
    }

    @Test public void onlyAnUnchangedPhoneAndVehicleGrantCanRefresh() throws Exception {
        var original = pair();
        assertTrue(original.sameGrant(session(),NOW));
        var changed = session();
        var row = changed.getJSONArray("vehicles").getJSONObject(0);
        row.put("nickname","renamed").put("model","C10");
        assertTrue(original.sameGrant(changed,NOW));
        for (String field : new String[]{"kind","url","instanceId","deviceId","accountScope","token"})
            assertFalse(original.sameGrant(session().put(field,"other-synthetic-value-123456"),NOW));
        for (String field : new String[]{"id","vin","carType","shared","boundOwner","shareExpiresAt","commandRights","grants","backendAccess"}) {
            changed = session();
            changed.getJSONArray("vehicles").getJSONObject(0).remove(field);
            assertFalse(original.sameGrant(changed,NOW));
        }
        changed = session();
        changed.getJSONArray("vehicles").getJSONObject(0).put("commandRights",new JSONArray().put("120"));
        assertFalse(original.sameGrant(changed,NOW));
        changed = session();
        changed.getJSONArray("vehicles").getJSONObject(0).put("shareExpiresAt",NOW+1);
        assertFalse(original.sameGrant(changed,NOW));
        changed = session();
        changed.getJSONArray("vehicles").getJSONObject(0).getJSONObject("backendAccess").put("historyOnly",true);
        assertFalse(original.sameGrant(changed,NOW));
        assertTrue(original.sameRole(0L));
        assertFalse(original.sameRole(null));
    }

    @Test public void statusAloneNeverRenewsOrRevivesALease() throws Exception {
        // A pre-upgrade, finite 24-hour lease is still subject to its original expiry.
        var grant = grant(NOW + 24L * 60 * 60 * 1000);
        long deadline = grant.validUntil();
        var status = new JSONObject().put("delegation",PairedKeyGrant.PROTOCOL).put("door_access","allowed")
            .put("grant_id",ID).put("continuation","available").put("valid_until",deadline+5_000);
        assertFalse(grant.due(status,NOW));
        assertTrue(grant.due(status,deadline-1));
        assertFalse(grant.due(status,deadline));
        assertFalse(grant.active(pair(),grant.installation(),deadline));
        assertFalse(grant.active(pair(),"other-install",NOW));
        assertTrue(grant.active(pair(),grant.installation(),NOW));
        assertTrue(grant(PairedKeyGrant.NO_EXPIRY).active(pair(),grant.installation(),NOW));
        assertFalse(grant(PairedKeyGrant.NO_EXPIRY + 1).active(pair(),grant.installation(),NOW));
        assertFalse(grant.due(status.put("valid_until",deadline),deadline-1));
        assertTrue(grant.revoked(status.put("valid_until",deadline-1)));
        status.put("valid_until",deadline+1);
        assertTrue(grant.revoked(status.put("grant_id",UUID.randomUUID().toString())));
        assertTrue(grant.revoked(status.put("grant_id",ID).put("door_access","not_granted")));
        assertEquals(deadline,grant.validUntil());
    }
}
