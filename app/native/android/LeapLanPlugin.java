package com.leapmore.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LeapLan")
public class LeapLanPlugin extends Plugin {
    private static final ExecutorService requests = Executors.newFixedThreadPool(4);

    @PluginMethod
    public void probe(PluginCall call) {
        String base = call.getString("base");
        if (!BackendTransport.isLANBase(base)) {
            call.reject("Invalid LAN address", "lan_address");
            return;
        }
        requests.execute(() -> {
            try {
                BackendTransport.probeLAN(base);
                call.resolve(new JSObject().put("reachable", true));
            } catch (BackendTransport.LanFailure diagnostic) {
                call.reject("LAN check failed", diagnostic.getMessage());
            } catch (Exception ignored) {
                call.reject("LAN check failed", "lan_unconfirmed");
            }
        });
    }

    @PluginMethod
    public void post(PluginCall call) {
        String base = call.getString("base"), body = call.getString("body");
        int timeout = call.getInt("timeoutMs", 30000);
        if (body == null || timeout <= 0 || timeout > 120000 || !BackendTransport.isLANBase(base)) {
            call.reject("invalid_format");
            return;
        }
        requests.execute(() -> {
            try {
                call.resolve(new JSObject().put("data", BackendTransport.lanPost(base, body, timeout)));
            } catch (BackendTransport.LanFailure diagnostic) {
                call.reject("LAN request failed", diagnostic.getMessage());
            } catch (Exception ignored) {
                call.reject("unavailable");
            }
        });
    }
}
