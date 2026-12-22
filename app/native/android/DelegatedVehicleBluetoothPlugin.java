package com.leapmore.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Reuse the same connection and original vehicle authentication. Only the
// paired enrollment entry points differ. No raw key API is exposed here.
@CapacitorPlugin(name = "DelegatedVehicleBluetooth")
public final class DelegatedVehicleBluetoothPlugin extends Plugin {
    private VehicleKeyConnection connection;
    @Override public void load() { connection = VehicleKeyConnection.shared(getContext()); }
    @Override protected void handleOnResume() { connection.resumePaired(this); }
    @Override protected void handleOnPause() { connection.pausePaired(this); }
    @Override protected void handleOnDestroy() { connection.pausePaired(this); }

    @PluginMethod public void registration(PluginCall call) {
        try { call.resolve(new JSObject().put("publicKey",PairedPhone.registration(true))); }
        catch (Exception ignored) { call.reject("请解锁手机后重新配对。","phone_binding_required"); }
    }
    @PluginMethod public void beginAuthorization(PluginCall call) { connection.beginApproval(call); }
    @PluginMethod public void finishAuthorization(PluginCall call) { connection.finishApproval(call); }
    @PluginMethod public void cancelAuthorization(PluginCall call) { connection.cancelApproval(call); }
    @PluginMethod public void suspendAuthorization(PluginCall call) { connection.suspendApproval(call); }
    @PluginMethod public void connectKey(PluginCall call) { connection.connectKey(call); }
    @PluginMethod public void disconnectKey(PluginCall call) { connection.disconnectKey(call); }
    @PluginMethod public void getSession(PluginCall call) { connection.getSession(call); }
    @PluginMethod public void getKeyDiagnostics(PluginCall call) { connection.getKeyDiagnostics(call, true); }
    @PluginMethod public void getPassiveKey(PluginCall call) { connection.getPassiveKey(call); }
    @PluginMethod public void setKeyZone(PluginCall call) { connection.setKeyZone(call); }
    @PluginMethod public void disableKey(PluginCall call) { connection.disableKey(call); }
    @PluginMethod public void setLock(PluginCall call) { connection.setLock(call); }
    void publish(String event, JSObject data) { notifyListeners(event, data); }
}
