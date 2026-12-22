package com.leapmore.app;

import static org.junit.Assert.*;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class BackendRecordingTest {
    private static final long NOW = 1_800_000_000_000L;
    private static JSONObject state() throws Exception {
        return RecorderCloud.json("vehicleId", "test-car", "freshness", "fresh", "reportedAt", NOW,
            "updatedAt", NOW + 1000, "receivedAt", NOW + 2000, "isDriving", true, "speedKmh", 42,
            "odometer", 1337, "charging", "unplugged", "latitude", 31.2, "longitude", 121,
            "mileageAllowed", true, "locationAllowed", true, "tirePressureKpa", new JSONArray(),
            "rangeReadings", RecorderCloud.json("mode", "WLTC", "ev", 320, "private", "private"),
            "fridges", RecorderCloud.json("notRecorded", 123));
    }
    private static RecordingSample sample(JSONObject row, boolean location) throws Exception {
        return RecordingSample.fromBackend(row, "test-car", location, NOW);
    }
    @Test
    public void journalContainsOnlyTripFieldsAndUsesTheVehicleClock() throws Exception {
        RecordingSample s = sample(state().put("token", "private"), true);
        assertTrue(s.moving());
        assertFalse(s.plugged());
        assertEquals(NOW, s.at);
        JSONObject saved = s.report(6000, NOW + 4000, true);
        assertEquals(0, saved.getJSONObject("payload").length());
        assertFalse(saved.getBoolean("t03"));
        assertEquals(6000, saved.getInt("delay"));
        assertEquals(Boolean.TRUE, saved.getJSONObject("state").get("mileageAllowed"));
        assertEquals(Boolean.TRUE, saved.getJSONObject("state").get("locationAllowed"));
        assertEquals(Boolean.FALSE, saved.getJSONObject("state").get("controlAllowed"));
        assertEquals(1337, saved.getJSONObject("state").getInt("odometer"));
        assertEquals(31.2, saved.getJSONObject("state").getDouble("latitude"), 0);
        assertEquals(320, saved.getJSONObject("state").getJSONObject("rangeReadings").getInt("ev"));
        assertFalse(saved.toString().contains("private"));
        assertFalse(saved.toString().contains("notRecorded"));
        assertTrue(s.report(6000, NOW, false).getJSONObject("state").has("fridges"));
        JSONObject oldModel = state().put("reportedAt", JSONObject.NULL);
        assertEquals(0, sample(oldModel, true).at);
        assertEquals(NOW - 10, sample(oldModel.put("recordingFallbackAt", NOW - 10), true).at);
        assertEquals(0, sample(state().put("reportedAt", NOW + 61_000), true).at);
        for (String freshness : new String[] {"unknown", "stale", "offline"})
            assertEquals(0, sample(state().put("freshness", freshness), true).at);
    }
    @Test
    public void bothEndsMustAllowPositionAndMileageFlagsAreStrict() throws Exception {
        assertTrue(sample(state(), false).state.isNull("longitude"));
        for (Object denied : new Object[] {false, 1, "true", JSONObject.NULL}) {
            RecordingSample s = sample(state().put("locationAllowed", denied), true);
            assertTrue(s.state.isNull("latitude"));
            assertEquals(Boolean.FALSE, s.state.get("locationAllowed"));
            assertTrue(s.report(6000, NOW, true).getJSONObject("state").isNull("longitude"));
            try {
                sample(state().put("mileageAllowed", denied), true);
                fail("missing mileage permission");
            } catch (RecorderCloud.Failure failure) { assertEquals("revoked", failure.kind); }
        }
        try {
            sample(state().put("vehicleId", "another"), true);
            fail("wrong vehicle");
        } catch (RecorderCloud.Failure failure) { assertEquals("binding", failure.kind); }
        for (String field : new String[] {"latitude", "speedKmh", "updatedAt", "charging", "reportedAt", "parked"}) {
            try {
                sample(state().put(field, "invalid"), true);
                fail("malformed " + field);
            } catch (RecorderCloud.Failure failure) { assertEquals("response", failure.kind); }
        }
    }
    @Test
    public void chargingAndLaunchUseNormalizedValuesWithoutCloudSignals() throws Exception {
        JSONObject parked = state().put("gear", 0).put("parked", true).put("isDriving", false)
            .put("speedKmh", 0).put("charging", "charging");
        RecordingSample s = sample(parked, true);
        assertTrue(s.plugged());
        assertFalse(s.moving());
        assertTrue(s.parked());
        assertTrue(s.charging());
        assertFalse(s.launchHint());
        assertTrue(sample(parked.put("ready", true), true).launchHint());
        RecordingSample direct = RecordingSample.from(RecorderCloud.json("code", 0, "data",
            RecorderCloud.json("vin", "direct", "signalMap", RecorderCloud.json("sts", NOW, "1010", 3))),
            "direct", false, false, NOW);
        assertTrue(direct.moving());
        assertFalse(direct.report(6000, NOW, true).has("state"));
        assertEquals("direct", direct.report(6000, NOW, true).getJSONObject("payload").getJSONObject("data").getString("vin"));
    }
}
