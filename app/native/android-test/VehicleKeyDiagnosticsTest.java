package com.leapmore.app;

import static org.junit.Assert.*;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;

/** Synthetic traces in the test package. Neither the target vault nor the adapter is touched. */
public class VehicleKeyDiagnosticsTest {
    @Test public void separateHandsetsAndBoundedAutomaticRetries() throws Exception {
        var context = InstrumentationRegistry.getInstrumentation().getContext();
        String scope = "backend:fixture:private-test-scope", vin = "TEST0000000000001";
        for (int i = 0; i < 10; i++) {
            var trace = new VehicleKeyDiagnostics(context, scope, vin, i >= 4);
            trace.note(VehicleKeyDiagnostics.Step.SCAN);
            trace.note(VehicleKeyDiagnostics.Step.CONNECT);
            trace.note(VehicleKeyDiagnostics.Step.LINK_LOST, 133);
            trace.end("private-test-scope 02:11:22:33:44:55");
        }
        var runs = VehicleKeyDiagnostics.read(context,scope,vin,null);
        assertEquals(6, runs.length());
        assertTrue(runs.getJSONObject(2).getBoolean("automatic"));
        assertFalse(runs.getJSONObject(3).getBoolean("automatic"));
        assertEquals(133, runs.getJSONObject(0).getJSONArray("events").getJSONObject(3).getInt("code"));
        assertFalse(runs.toString().contains(vin));
        assertFalse(runs.toString().contains("private-test-scope"));
        assertFalse(runs.toString().contains("02:11"));
        assertEquals(0, VehicleKeyDiagnostics.read(context,scope,"TEST0000000000002",null).length());
        assertEquals(0, VehicleKeyDiagnostics.read(context,"other",vin,null).length());
        var active = new VehicleKeyDiagnostics(context,"other",vin,false);
        active.note(VehicleKeyDiagnostics.Step.AUTH);
        assertEquals(1, VehicleKeyDiagnostics.read(context,"other",vin,active).length());
        active.end("车端未确认蓝牙钥匙认证。");
        assertTrue(VehicleKeyDiagnostics.read(context,"other",vin,null).toString().contains("EXPIRED"));
        assertEquals(0, VehicleKeyDiagnostics.read(context,scope,vin,null).length());
    }
}
