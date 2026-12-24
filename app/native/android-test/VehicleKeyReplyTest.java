package com.leapmore.app;

import static org.junit.Assert.*;

import com.leapmore.app.VehicleKeyConnection.Credential;
import com.leapmore.app.VehicleKeyProtocol.Profile;
import com.leapmore.app.VehicleKeyProtocol.Recovery;
import com.leapmore.app.VehicleKeyProtocol.Zone;
import java.util.ArrayList;
import java.util.Arrays;
import org.json.JSONObject;
import org.junit.Test;

/** Offline regression vectors. No device access, cloud account or real credential required. */
public class VehicleKeyReplyTest {
    @Test public void versionedAndLegacyRepliesRemainDistinctFromCommandResults() {
        for (String value : new String[]{"0;2;2.0.0", "0;2;2.0.0;", "0;1;1.9.0", "0;2", "0;fixture;"}) {
            assertTrue(value, VehicleKeyProtocol.acceptsAuthentication(value));
            assertFalse(VehicleKeyProtocol.acceptsConfiguration(value));
        }
        assertEquals(Boolean.TRUE, VehicleKeyProtocol.lockState("0;2;2.0.0"));
        assertEquals(Boolean.FALSE, VehicleKeyProtocol.lockState("0;1;1.9.0"));
        assertNull(VehicleKeyProtocol.lockState("0;0;2.0.0"));
        for (String value : new String[]{"0;", "0;;", "0;2;2.0", "0;2;2.0.0;extra", "0;2;2.0.0\n",
                "0;3;2.0.0", "0;1;denied", "1;00ff", "2;00;3", "2;3;0", "0;2;;", "0;\t", "0;\u0000"}) {
            assertFalse(value, VehicleKeyProtocol.acceptsAuthentication(value));
        }
        for (String value : new String[]{"2;3;0", "2;3;00", "2;00;3", "2;0;3", "2;00;3;"}) {
            assertTrue(value, VehicleKeyProtocol.acceptsConfiguration(value));
            assertTrue(value, VehicleKeyProtocol.isConfigurationReply(value));
        }
        for (String value : new String[]{"2;3;1", "2;17;3", "2;1;0", "2;00;3;1", "2;3;000", "2;3;0\r", "1;0;3"}) {
            assertFalse(value, VehicleKeyProtocol.acceptsConfiguration(value));
        }
        assertTrue(VehicleKeyProtocol.isConfigurationReply("2;17;3"));
        assertFalse(VehicleKeyProtocol.isConfigurationReply("2;00;2"));
    }

    @Test public void areaAndNegativeEventsCannotConfirmLocks() throws Exception {
        byte[] area = {(byte) 0xaa, (byte) 0xac, 2, 0, 0, 3, 2, 0, 0, 0, 7, 1};
        byte[] rejected = {(byte) 0xaa, (byte) 0xac, 2, 0, 0, 1, 2, 0, 0, 0, 7, 17};
        for (int split = 1; split < area.length; split++) {
            var frames = new ArrayList<VehicleKeyProtocol.Frame>();
            var decoder = new VehicleKeyProtocol.Decoder();
            decoder.append(Arrays.copyOf(area, split), frames::add);
            assertTrue(frames.isEmpty());
            decoder.append(Arrays.copyOfRange(area, split, area.length), frames::add);
            decoder.append(rejected, frames::add);
            assertEquals(2, frames.size());
            assertEquals(3, frames.get(0).event());
            assertEquals(-1, frames.get(0).rejectionCode());
            assertEquals(17, frames.get(1).rejectionCode());
            for (var event : frames) assertFalse(event.confirms(true) || event.confirms(false));
        }
    }

    @Test public void recoveryIsBoundedAndNeverRetriesPermanentDenials() {
        for (int code : new int[]{3,4,7}) {
            var policy = new VehicleKeyProtocol.RecoveryPolicy();
            assertEquals(Recovery.NONE, policy.rejected(false, code));
            assertEquals(Recovery.FULL, policy.rejected(true, code));
            assertEquals(Recovery.NONE, policy.rejected(true, code));
        }
        var policy = new VehicleKeyProtocol.RecoveryPolicy();
        assertEquals(Recovery.RETRY, policy.rejected(false,17));
        assertEquals(Recovery.NONE, policy.rejected(false,17));
        for (int code : new int[]{0,1,2,5,8,9,255}) assertEquals(Recovery.NONE, policy.rejected(true, code));
    }

    @Test public void aFragmentFromThePriorRequestCannotConfirmTheNextOne() throws Exception {
        var decoder = new VehicleKeyProtocol.Decoder();
        var frames = new ArrayList<VehicleKeyProtocol.Frame>();
        byte[] control = {(byte) 0xaa, (byte) 0xac, 2, 0, 0, 2, 3, 0, 0, 0, 7, 1, 2};
        decoder.append(Arrays.copyOf(control, 6), frames::add);
        decoder.beginRequest();
        decoder.append(Arrays.copyOfRange(control, 6, 10), frames::add);
        decoder.append(Arrays.copyOfRange(control, 10, control.length), frames::add);
        assertTrue(frames.get(0).startedBeforeRequest());
        assertFalse(frames.get(0).confirms(true));
        decoder.append(control, frames::add);
        assertTrue(frames.get(1).confirms(true));
        byte[] batch = {(byte) 0xaa,(byte) 0xab,1,0,0,0,42, (byte) 0xaa,(byte) 0xab,1,0};
        decoder.append(batch, frames::add);
        assertFalse(frames.get(2).startedBeforeRequest());
        decoder.beginRequest();
        decoder.append(new byte[]{0,0,43, (byte) 0xaa,(byte) 0xab,1,0,0,0,44}, frames::add);
        assertTrue(frames.get(3).startedBeforeRequest());
        assertFalse(frames.get(4).startedBeforeRequest());
    }

    @Test public void cloudCalibrationIsValidatedAndManualDistanceWins() {
        Profile profile = new Profile(9, "68;1.23;06;18");
        assertEquals("68;1.23;06;18", profile.resolve(true, Zone.DEFAULT).text());
        assertEquals("68;1.23;04;18", profile.resolve(false, Zone.NEAR).text());
        assertEquals("68;1.23;07;18", profile.resolve(false, Zone.FAR).text());
        byte[] body = VehicleKeyProtocol.configurationBody(false, false, true, 9, Zone.DEFAULT, 0, profile);
        assertArrayEquals(new byte[]{68,123,0,6,18,1,0,0,1}, Arrays.copyOfRange(body, 9, body.length));
        for (String bad : new String[]{"1;0.00;02;13", "1;1.00;10;13", "256;0.01;01;15", "1;655.36;02;12", "1;1;2;3"}) {
            Profile invalid = new Profile(11, bad);
            assertEquals(Profile.DEFAULT, invalid);
            assertEquals("69;1.00;04;21", invalid.resolve(true, Zone.DEFAULT).text());
        }
    }

    @Test public void onlyBoundConfirmedKeysCanRetainAReconnectCredential() throws Exception {
        var original = new Credential("vin", "driver", "phone", "address", "peer", "card", "text", "proof",
            true, 9, true, false, null, true, 0, Zone.NEAR, Zone.DEFAULT, false);
        String token = "1234abcd";
        assertEquals(token, VehicleKeyProtocol.receivedToken("1;" + token + ";"));
        assertNull(VehicleKeyProtocol.receivedToken("1;" + token + ";;"));
        assertNull(VehicleKeyProtocol.receivedToken("0;" + token));
        var waiting = original.advertised(9);
        var confirmed = waiting.authenticated(Zone.NEAR, true, token);
        assertEquals(token, confirmed.reconnectToken());
        assertEquals(confirmed, Credential.decode(new JSONObject(confirmed.encode().toString())));
        assertFalse(confirmed.status().toString().contains(token));
        assertFalse(confirmed.toString().contains(token));
        assertNull(confirmed.pause().reconnectToken());
        assertNull(confirmed.withoutReconnect().reconnectToken());
        assertNull(original.confirmed(Zone.NEAR).advertised(9).profile().minor());
        assertNull(original.confirmed(Zone.NEAR).forAuthentication().profile().minor());
        assertEquals(Integer.valueOf(9), original.forAuthentication().profile().minor());
        assertEquals(Integer.valueOf(8), original.advertised(8).forAuthentication().profile().minor());
        assertNull(Credential.decode(waiting.encode().put("reconnectToken", token)).reconnectToken());
        assertEquals(8, Credential.decode(original.encode().put("protocolMinor", 8)).advertised(9).minor());
        for (String bad : new String[]{"", "1", "xyz0", "00;1", "aa".repeat(513)}) {
            assertNull(Credential.decode(confirmed.encode().put("reconnectToken", bad)).reconnectToken());
        }
        var blocked = Credential.decode(confirmed.authenticated(Zone.FAR, false, token).encode());
        assertTrue(blocked.configurationPending());
        assertFalse(blocked.pending());
        assertFalse(blocked.waitForVehicle());
        assertNull(blocked.reconnectToken());
        assertEquals(original.proof(), blocked.proof());
        assertEquals(Zone.NEAR, blocked.appliedZone());
        assertTrue(blocked.confirmed(Zone.FAR).waitForVehicle());
    }
}
