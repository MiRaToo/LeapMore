package com.leapmore.app;

import com.leapmore.app.VehicleKeyDiagnostics.Step;
import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.os.SystemClock;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.JSArray;
import com.getcapacitor.PluginCall;
import com.leapmore.app.VehicleKeyProtocol.Zone;
import com.leapmore.app.VehicleKeyProtocol.Profile;
import java.lang.ref.WeakReference;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.Collections;
import java.util.UUID;
import org.json.JSONObject;

@SuppressLint("MissingPermission")
final class VehicleKeyConnection {
    private static final UUID SERVICE = UUID.fromString("0000fffe-0000-1000-8000-00805f9b34fb");
    private static final UUID DATA = UUID.fromString("0000fff2-0000-1000-8000-00805f9b34fb");
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static VehicleKeyConnection shared;
    static synchronized VehicleKeyConnection shared(Context context) {
        if (shared == null) shared = new VehicleKeyConnection(context.getApplicationContext());
        return shared;
    }

    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final SharedPreferences.OnSharedPreferenceChangeListener accountChanges;
    private WeakReference<VehicleBluetoothPlugin> plugin = new WeakReference<>(null);
    private WeakReference<DelegatedVehicleBluetoothPlugin> pairedPlugin = new WeakReference<>(null);
    private final Runnable reconnect = this::restoreConnection;
    private final Runnable expireShare = this::checkAuthorization;
    private long shareExpiresAt;
    private Link active;
    private Credential configured;
    private boolean connectionIssue;
    private boolean foreground;
    private boolean serviceRunning;
    private boolean serviceRequested;
    private int reconnectDelay = 5_000;

    private VehicleKeyConnection(Context context) {
        this.context = context;
        configured = Credential.read(context);
        accountChanges = (preferences, name) -> {
            if (name == null || "leapmotor-session".equals(name) || "leapmore-backend".equals(name))
                main.post(this::checkAuthorization);
        };
        context.getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE)
            .registerOnSharedPreferenceChangeListener(accountChanges);
    }

    void resume(VehicleBluetoothPlugin observer) {
        main.post(() -> {
            plugin = new WeakReference<>(observer);
            foreground = true;
            checkAuthorization();
            serviceRequested = false;
            ensureService();
        });
    }

    void resumePaired(DelegatedVehicleBluetoothPlugin observer) {
        main.post(() -> {
            pairedPlugin = new WeakReference<>(observer);
            foreground = true;
            checkAuthorization();
            ensureService();
        });
    }

    void pausePaired(DelegatedVehicleBluetoothPlugin observer) {
        main.post(() -> { if (pairedPlugin.get() == observer) suspend(); });
    }

    private void ensureService() {
        if (foreground) requestService();
    }

    void restoreAfterRestart() {
        // Read-only preflight. Never enroll, clear or resume a paused key on a broadcast.
        if (configured == null || !configured.restoreOnRestart() || !permitted() || accessUntil(configured) < 0) return;
        requestService();
    }

    private void requestService() {
        if (serviceRunning || serviceRequested || configured == null
                || !configured.waitForVehicle() || !permitted()) return;
        // The service also listens for the adapter being switched on later.
        serviceRequested = true;
        try { VehicleKeyService.start(context); }
        catch (RuntimeException ignored) { serviceRequested = false; /* Retry on foreground resume. */ }
    }

    void pause(VehicleBluetoothPlugin observer) {
        main.post(() -> {
            if (plugin.get() == observer) suspend();
        });
    }

    boolean serviceStarted() {
        serviceRequested = false;
        checkAuthorization();
        if (configured == null || !configured.waitForVehicle() || !permitted()) return false;
        serviceRunning = true;
        restoreConnection();
        publish("sessionChanged", new JSObject());
        return true;
    }

    void serviceStopped() {
        serviceRunning = false;
        main.removeCallbacks(reconnect);
        if (active != null && active.background()) active.close("后台蓝牙已停止。");
        publish("sessionChanged", new JSObject());
    }

    void radioChanged() {
        if (!radioReady() && active != null) active.close("手机蓝牙已关闭。");
        if (radioReady()) restoreConnection();
    }

    private void watchExpiry(long until) {
        main.removeCallbacks(expireShare);
        shareExpiresAt = until;
        if (until > 0 && until != PairedKeyGrant.NO_EXPIRY) main.postDelayed(expireShare, Math.max(0, until - System.currentTimeMillis()));
    }

    private SharedPreferences vault() {
        return context.getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE);
    }

    // Vehicle-list refreshes write the same vault entry as first pairing. Recheck
    // both snapshots on the BLE thread. Only a change of grant or a source
    // switch requires pausing the original record or cancelling an approval.
    boolean beforeBackendWrite(String next) {
        try {
            PairedKeyGrant.Pair current = operation == null ? null : operation.pair();
            if (current == null && configured != null && configured.lease() != null && !configured.paused()
                && accessUntil(configured) > 0) {
                var lease = configured.lease();
                current = PairedPhone.pairing(context,lease.scope(),lease.ref(),configured.vin());
            }
            if (current != null && current.equals(PairedPhone.pairing(context,current.scope(),current.ref(),current.vin()))
                && current.sameGrant(new JSONObject(next), System.currentTimeMillis())) return true;
        } catch (Exception ignored) { /* A malformed, narrowed or changed pairing must pause. */ }
        return pauseForBackend();
    }

    private boolean pauseForBackend() {
        cancelPending();
        main.removeCallbacks(review);
        nextReview = 0;
        if (configured == null) return !vault().contains(Credential.STORE);
        if (configured.paused()) return true;
        var paused = configured.pause();
        try { Credential.save(context, paused); }
        catch (Exception e) { return false; }
        configured = paused;
        main.removeCallbacks(reconnect);
        serviceRequested = false;
        if (active != null) active.close("已暂停直连蓝牙钥匙。");
        VehicleKeyService.stop(context);
        watchExpiry(paused.sharedUntil() == null ? 0 : paused.sharedUntil());
        publish("sessionChanged", new JSObject());
        return true;
    }

    private void checkAuthorization() {
        if (configured != null && configured.paused()) {
            if (configured.lease() != null) {
                // A revoked pairing cannot use the record, and cannot delete a
                // confirmed original just by changing source or credentials.
                if (!vault().contains(Credential.STORE)) clearPassive();
                else watchExpiry(0);
                return;
            }
            long until = configured.sharedUntil() == null ? 0 : configured.sharedUntil();
            // An unpair event alone never reactivates the key. A new direct
            // account must match all original bindings before re-enrollment.
            if (!vault().contains(Credential.STORE) || (until != 0 && until <= System.currentTimeMillis()) ||
                    (!vault().contains("leapmore-backend") && vault().contains("leapmotor-session") && accessUntil(configured) < 0)) {
                clearPassive();
            } else watchExpiry(until);
            return;
        }
        long until = configured == null ? 0 : accessUntil(configured);
        if (until < 0) {
            if (configured.lease() == null) clearPassive();
            else suspendPaired();
            return;
        }
        if (configured != null && configured.lease() != null) scheduleReview();
        if (active != null && active.key != configured) {
            long pending = accessUntil(active.key);
            if (pending < 0) active.close("蓝牙钥匙授权已失效。");
            else until = pending;
        }
        watchExpiry(until);
    }

    private void publish(String event, JSObject data) {
        var observer = plugin.get();
        if (observer != null) observer.publish(event, data);
        var paired = pairedPlugin.get();
        if (paired != null) paired.publish(event, data);
    }

    // Enrollment only stores a cloud-authorized credential. It never creates a connected session.
    void enrollKey(PluginCall call) {
        main.post(() -> {
            checkAuthorization();
            Credential key = Credential.fromCall(context, call);
            if (!canConfigure(call, key)) return;
            try {
                key.validate();
            } catch (GeneralSecurityException | IllegalArgumentException e) {
                call.reject("蓝牙钥匙证书无效。");
                return;
            }
            try {
                Credential.save(context, key);
            } catch (Exception e) {
                call.reject("无法安全保存蓝牙钥匙。");
                return;
            }
            if (active != null) active.close("蓝牙钥匙已更新。");
            main.removeCallbacks(reconnect);
            configured = key;
            connectionIssue = false;
            watchExpiry(key.sharedUntil() == null ? 0 : key.sharedUntil());
            reconnectDelay = 5_000;
            serviceRequested = false;
            ensureService();
            call.resolve(key.status().put("running", serviceRunning));
            publish("sessionChanged", new JSObject());
            if (serviceRunning) restoreConnection();
        });
    }

    private final java.util.concurrent.ExecutorService approvals = java.util.concurrent.Executors.newSingleThreadExecutor();
    private final Runnable review = this::reviewPaired;
    private long nextReview;
    private PairedKeyGrant.Pending operation;
    private boolean finishing;

    private void suspendPaired() {
        if (configured == null || configured.lease() == null || configured.paused()) return;
        main.removeCallbacks(review);
        nextReview = 0;
        if (!pauseForBackend()) {
            // Fail closed in memory on a vault write failure, without deleting the original.
            configured = configured.pause();
            if (active != null) active.close("本机蓝牙授权已暂停。");
            watchExpiry(0);
            main.removeCallbacks(reconnect);
            VehicleKeyService.stop(context);
            publish("sessionChanged", new JSObject());
        }
    }

    private void scheduleReview() {
        if (configured == null || configured.lease() == null || configured.paused() || nextReview != 0) return;
        nextReview = android.os.SystemClock.elapsedRealtime() + 1;
        main.post(review);
    }

    private void reviewPaired() {
        if (configured == null || configured.lease() == null || configured.paused() || (!foreground && !serviceRunning)) {
            nextReview = 0;
            return;
        }
        Credential original = configured;
        var lease = original.lease();
        String vin = original.vin();
        approvals.execute(() -> {
            boolean revoked;
            PairedKeyGrant.Lease renewal = null;
            try {
                JSONObject status = BackendTransport.phoneRequest(context,lease.scope(),lease.ref(),vin,false,
                    new JSONObject().put("vehicle_ref",lease.ref()));
                revoked = lease.revoked(status);
                if (!revoked) renewal = PairedPhone.renew(context,original,status);
            } catch (BackendTransport.Failure e) {
                revoked = e.getMessage().matches("unauthorized|upstream_auth|forbidden|vehicle_unavailable|unsupported|ha_auth");
            } catch (Exception ignored) {
                // A transient outage cannot expand the approval or extend its deadline.
                revoked = false;
            }
            boolean stop = revoked;
            var renewed = renewal;
            main.post(() -> {
                if (configured == null || configured.lease() != lease || configured.paused()) return;
                if (stop || accessUntil(configured) < 0) { suspendPaired(); return; }
                // Never resurrect a paused or replaced grant. Preserve any settings and
                // BLE acknowledgement that changed while the request was in flight.
                if (renewed != null && vault().contains(Credential.STORE)) {
                    Credential next = configured.withLease(renewed);
                    long until = accessUntil(next);
                    if (until > lease.validUntil()) {
                        try {
                            Credential.save(context,next);
                            configured = next;
                            if (active != null && active.key.lease() == lease) active.key = active.key.withLease(renewed);
                            watchExpiry(until);
                            publish("sessionChanged",new JSObject());
                        } catch (Exception ignored) { /* Keep the previous deadline and retry later. */ }
                    }
                }
                main.removeCallbacks(review);
                nextReview = android.os.SystemClock.elapsedRealtime() + 300_000;
                main.postDelayed(review, 300_000);
            });
        });
    }

    private void verifyOriginal(PairedKeyGrant.Pending request, Credential old) throws Exception {
        var pair = request.pair();
        request.validate(System.currentTimeMillis());
        PairedKeyGrant.check(foreground && active == null && old == configured &&
            pair.equals(PairedPhone.pairing(context,pair.scope(),pair.ref(),pair.vin())));
        if ("enroll".equals(request.purpose())) {
            PairedKeyGrant.check(old == null && !vault().contains(Credential.STORE));
        } else {
            PairedKeyGrant.check(old != null && old.paused() && pair.vin().equals(old.vin())
                && (!old.pending() || old.lease() != null)
                && pair.sameRole(old.sharedUntil()) && old.device().matches("[A-Za-z0-9_-]{1,128}")
                && vault().contains(Credential.STORE));
            if (old.lease() != null)
                PairedKeyGrant.check(old.lease().installation().equals(PairedPhone.installation(PairedPhone.registration(false))));
        }
    }

    void beginApproval(PluginCall call) {
        main.post(() -> {
            try {
                checkAuthorization();
                if (operation != null && operation.started()+60_000L <= System.currentTimeMillis()) cancelPending();
                PairedKeyGrant.check(operation == null);
                var pair = PairedPhone.pairing(context,call.getString("scope"),call.getString("vehicleId",""),call.getString("vin"));
                var request = new PairedKeyGrant.Pending(pair, call.getString("sessionId"), call.getString("purpose"),
                    UUID.randomUUID().toString(), System.currentTimeMillis());
                verifyOriginal(request,configured);
                PairedPhone.registration(false);
                operation = request;
                call.resolve(new JSObject().put("sessionId",request.operation()).put("purpose",request.purpose())
                    .put("requestId",request.request()));
            } catch (Exception ignored) { call.reject("请核对原机钥匙和当前配对。","binding_mismatch"); }
        });
    }

    void cancelPending() { operation = null; finishing = false; }

    void cancelApproval(PluginCall call) {
        main.post(() -> {
            if (operation != null && operation.operation().equals(call.getString("sessionId"))) cancelPending();
            call.resolve();
        });
    }

    void suspendApproval(PluginCall call) {
        main.post(() -> {
            if (configured != null && configured.lease() != null && configured.vin().equals(call.getString("vin"))
                && configured.lease().ref().equals(call.getString("vehicleId"))
                && configured.lease().scope().equals(call.getString("scope"))
                && configured.lease().grantId().equals(call.getString("grantId"))) suspendPaired();
            call.resolve();
        });
    }

    void finishApproval(PluginCall call) {
        main.post(() -> {
            var request = operation;
            var old = configured;
            if (request == null || finishing || !request.operation().equals(call.getString("sessionId"))) {
                call.reject("开通申请已失效。","expired"); return;
            }
            try {
                verifyOriginal(request,old);
                var pair = request.pair();
                String receipt = call.getString("receiptId"), grant = call.getString("grantId");
                PairedKeyGrant.check(request.request().equals(call.getString("requestId"))
                    && request.purpose().equals(call.getString("purpose")) && pair.scope().equals(call.getString("scope"))
                    && pair.ref().equals(call.getString("vehicleId")) && pair.vin().equals(call.getString("vin"))
                    && PairedKeyGrant.uuid(receipt) && PairedKeyGrant.uuid(grant));
                long deadline = PairedKeyGrant.integer(call.getData(),"validUntil");
                Boolean unlock = call.getBoolean("autoUnlock"), lock = call.getBoolean("autoLock");
                Zone zone = Zone.parse(call.getString("zone",""));
                PairedKeyGrant.check(zone != null && unlock != null && lock != null && deadline > System.currentTimeMillis()
                    && PairedKeyGrant.withinGrant(deadline, request.pair()));
                finishing = true;
                approvals.execute(() -> {
                    try {
                        if (old != null) old.validate();
                        String registration = PairedPhone.registration(false);
                        String installation = PairedPhone.installation(registration);
                        String previous = old == null ? "-" : pair.previous(receipt, registration, old.account());
                        JSONObject reply = PairedPhone.redeem(context,request,receipt,grant,previous);
                        JSONObject issued = old == null ? reply.getJSONObject("activation") : null;
                        String account = old == null ? issued.getString("account") : old.account();
                        var lease = request.accept(reply,receipt,grant,deadline,registration,installation,account,System.currentTimeMillis());
                        Credential approved;
                        if (old != null) {
                            // No key crosses the network during continuation. Preserve the confirmed
                            // login-device identity and material from the original local record.
                            approved = new Credential(old.vin(),old.account(),old.device(),old.address(),old.publicKey(),
                                old.card(),old.template(),old.proof(),old.modernCar(),old.minor(),unlock,lock,old.sharedUntil(),
                                true,old.keyType(),zone,old.appliedZone(),false,lease,
                                old.pending() ? old.profile() : old.profile().preservingFormat(),false,null);
                        } else {
                            String address = issued.getString("address");
                            int type = issued.getInt("keyType");
                            PairedKeyGrant.check(installation.equals(issued.opt("installation"))
                                && BluetoothAdapter.checkBluetoothAddress(address) && VehicleKeyProtocol.supports(type));
                            Profile profile = Credential.profile(issued);
                            approved = new Credential(pair.vin(),account,installation,address,issued.getString("ecdhPublicKey"),
                                issued.getString("passwordCard"),issued.getString("plainText"),issued.getString("signResult"),
                                pair.modernCar(),profile.minor() != null ? profile.minor() : pair.modernCar() ? 9 : 8,unlock,lock,
                                pair.shared() ? Long.valueOf(pair.shareUntil()) : null,true,type,
                                zone,Zone.DEFAULT,false,lease,profile,false,null);
                        }
                        approved.validate();
                        main.post(() -> saveApproval(request,old,approved,reply.optLong("expires_at"),call));
                    } catch (Exception error) {
                        String code = error instanceof BackendTransport.Failure ? error.getMessage()
                            : old != null ? "binding_mismatch" : "activation_invalid";
                        main.post(() -> {
                            if (request == operation) cancelPending();
                            call.reject("本机未完成授权。",code);
                        });
                    }
                });
            } catch (Exception ignored) {
                cancelPending();
                call.reject("审批已失效，请重新检查。","binding_mismatch");
            }
        });
    }

    private void saveApproval(PairedKeyGrant.Pending request, Credential original, Credential approved,
                              long expires, PluginCall call) {
        try {
            PairedKeyGrant.check(operation == request && finishing && expires > System.currentTimeMillis());
            verifyOriginal(request,original);
            long until = accessUntil(approved);
            PairedKeyGrant.check(until > System.currentTimeMillis());
            Credential.save(context, approved);
            configured = approved;
            connectionIssue = false;
            cancelPending();
            watchExpiry(until);
            main.removeCallbacks(review);
            nextReview = 0;
            scheduleReview();
            main.removeCallbacks(reconnect);
            reconnectDelay = 5_000;
            serviceRequested = false;
            // No local identity, account, credential or backend secret crosses the JS boundary.
            call.resolve(new JSObject().put("scope",approved.visibleAccount()).put("vehicleId",request.pair().ref())
                .put("vin",approved.vin()).put("sessionId",request.operation()).put("purpose",request.purpose())
                .put("enabled",true).put("paused",false).put("pending",true).put("grantId",approved.lease().grantId())
                .put("validUntil",until).put("autoUnlock",approved.autoUnlock()).put("autoLock",approved.autoLock())
                .put("zone",approved.zone().value));
            publish("sessionChanged", new JSObject());
            ensureService();
            if (serviceRunning) restoreConnection();
        } catch (Exception ignored) {
            if (request == operation) cancelPending();
            call.reject("保存未完成，请保留本机记录并重新检查。","key_save_unconfirmed");
        }
    }

    private boolean canConfigure(PluginCall call, Credential key) {
        if (!foreground || key == null || accessUntil(key) < 0 || !call.getString("sessionId", "").matches("[a-f0-9-]{36}")) {
            call.reject("当前账号没有匹配的蓝牙钥匙授权。");
        } else if (configured != null && !configured.matches(call)) {
            call.reject("请先关闭另一辆车在本机启用的蓝牙钥匙。");
        } else if (active != null && active.connecting != null) {
            call.reject("蓝牙钥匙设置正在进行。");
        } else return true;
        return false;
    }

    public void connectKey(PluginCall call) {
        main.post(() -> {
            if (!foreground || !permitted()) {
                call.reject("请开启蓝牙权限并保持应用在前台完成设置。");
                return;
            }
            checkAuthorization();
            String session = call.getString("sessionId", "");
            boolean update = Boolean.TRUE.equals(call.getBoolean("usePairedKey", false));
            Credential key = update && configured != null && !configured.paused() && configured.matchesGrant(call)
                ? configured.withMode(call) : null;
            if (!canConfigure(call, key)) return;
            try {
                BluetoothAdapter radio = adapter();
                BluetoothLeScanner scanner = radio == null || !radio.isEnabled() ? null : radio.getBluetoothLeScanner();
                if (scanner == null) { call.reject("请先开启手机蓝牙。"); return; }
                if (active != null) active.close("蓝牙连接已切换。");
                main.removeCallbacks(reconnect);
                active = new Link(call, scanner, key, session);
                active.scan();
            } catch (GeneralSecurityException | RuntimeException error) {
                if (active != null) active.close("蓝牙钥匙认证初始化失败。");
                else { call.reject("蓝牙钥匙认证初始化失败。"); retry(); }
            }
        });
    }

    void getPassiveKey(PluginCall call) {
        main.post(() -> {
            checkAuthorization();
            ensureService();
            var key = configured;
            String scope = call.getString("accountId", "");
            if (scope.startsWith("backend:") && (key == null || key.paused())) {
                try {
                    var pair = PairedPhone.pairing(context,scope,null,call.getString("vin",""));
                    if (key == null && !vault().contains(Credential.STORE)) {
                        call.resolve(new JSObject().put("enabled",false).put("paused",false));
                        return;
                    }
                    if (key != null && key.vin().equals(pair.vin()) && key.paused()) {
                        var reported = key.status().put("accountId",scope).put("running",false);
                        if (key.pending() && key.lease()!=null) reported.put("resumePending",true);
                        call.resolve(reported);
                        return;
                    }
                } catch (Exception ignored) { }
                call.reject("本机钥匙记录暂时无法确认。");
                return;
            }
            call.resolve(key != null && key.matches(call) && (!key.paused() || accessUntil(key) >= 0)
                ? key.status().put("running", key.waitForVehicle() && serviceRunning).put("connectionIssue", connectionIssue)
                : new JSObject().put("enabled", false));
        });
    }

    void setKeyZone(PluginCall call) {
        main.post(() -> {
            checkAuthorization();
            Zone zone = Zone.parse(call.getString("zone", ""));
            if (zone == null) {
                call.reject("无效的感应区档位。");
                return;
            }
            if (configured == null || configured.paused() || !configured.matchesGrant(call)) {
                call.resolve(new JSObject().put("enabled", false));
                return;
            }
            if (configured.zone() != zone) {
                var updated = configured.withZone(zone);
                try { Credential.save(context, updated); }
                catch (Exception e) { call.reject("无法保存感应区设置。"); return; }
                configured = updated;
            }
            call.resolve(configured.status().put("running", configured.waitForVehicle() && serviceRunning));
        });
    }

    void disableKey(PluginCall call) {
        main.post(() -> {
            if (vault().contains("leapmore-backend")) {
                if (configured == null || configured.lease() == null || !configured.matchesGrant(call)) {
                    call.reject("授权已变更，请重新核对本机钥匙。"); return;
                }
                if (Boolean.TRUE.equals(call.getBoolean("removeLocal"))) {
                    if (!foreground || operation != null || configured.paused()
                            || !configured.equals(Credential.read(context)) || !Credential.remove(context)) {
                        call.reject("未能确认删除本机钥匙，请重新检查。"); return;
                    }
                    clearRuntime();
                    call.resolve(new JSObject().put("enabled", false).put("paused", false).put("removed", true));
                    return;
                }
                suspendPaired();
                call.resolve(new JSObject().put("enabled",false).put("paused",true)
                    .put("resumePending",configured.pending()));
                return;
            }
            if (Boolean.TRUE.equals(call.getBoolean("removeLocal"))) {
                call.reject("授权已变更，请重新核对本机钥匙。"); return;
            }
            if (configured != null && configured.matches(call) && !clearPassive()) {
                call.reject("无法从本机安全存储中移除蓝牙钥匙。");
                return;
            }
            call.resolve(new JSObject().put("enabled", false));
        });
    }

    private boolean clearPassive() {
        boolean removed = Credential.remove(context);
        clearRuntime();
        return removed;
    }

    private void clearRuntime() {
        cancelPending();
        main.removeCallbacks(review);
        nextReview = 0;
        watchExpiry(0);
        main.removeCallbacks(reconnect);
        serviceRequested = false;
        configured = null;
        if (active != null) active.close("本机蓝牙钥匙已停用。");
        VehicleKeyService.stop(context);
        publish("sessionChanged", new JSObject());
    }

    private BluetoothAdapter adapter() {
        BluetoothManager manager = context.getSystemService(BluetoothManager.class);
        return manager == null ? null : manager.getAdapter();
    }

    private boolean radioReady() {
        try {
            if (Build.VERSION.SDK_INT >= 31 && !allowed(Manifest.permission.BLUETOOTH_CONNECT)) return false;
            BluetoothAdapter radio = adapter();
            return radio != null && radio.isEnabled();
        } catch (RuntimeException e) { return false; }
    }

    private void restoreConnection() {
        main.removeCallbacks(reconnect);
        if (!serviceRunning || active != null || configured == null || !configured.waitForVehicle()) return;
        checkAuthorization();
        if (configured == null || !configured.waitForVehicle() || accessUntil(configured) < 0 || !permitted() || !radioReady()) return;
        try {
            if (configured.pending()) {
                // Discover only the cloud-provided address, and learn its advertised version once.
                BluetoothLeScanner scanner = adapter().getBluetoothLeScanner();
                if (scanner == null) { retry(); return; }
                active = new Link(null, scanner, configured, UUID.randomUUID().toString());
                active.scan();
                return;
            }
            BluetoothDevice device = adapter().getRemoteDevice(configured.address());
            active = new Link(null, null, configured, UUID.randomUUID().toString());
            active.openGatt(device, true);
        } catch (GeneralSecurityException | RuntimeException e) {
            if (active != null) active.close("正在重连车辆蓝牙。");
            else retry();
        }
    }

    private void retry() {
        main.removeCallbacks(reconnect);
        if (serviceRunning && configured != null && configured.waitForVehicle()) {
            main.postDelayed(reconnect, reconnectDelay);
            reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
        }
    }

    void getKeyDiagnostics(PluginCall call, boolean paired) {
        main.post(() -> {
            String scope = call.getString("accountId", ""), vin = call.getString("vin", "");
            try {
                if (paired) PairedPhone.pairing(context, scope, null, vin);
                else {
                    JSONObject data = new JSONObject(LeapVaultPlugin.stored(context, "leapmotor-session"));
                    String device = data.getString("deviceId");
                    if (currentGrant(context, scope, device, vin, false) < 0 &&
                        currentGrant(context, scope, device, vin, true) < 0) throw new IllegalStateException();
                }
                call.resolve(new JSObject().put("runs", VehicleKeyDiagnostics.read(context, scope, vin,
                    active == null ? null : active.trace)));
            } catch (Exception ignored) { call.reject("无法核对本车的蓝牙连接记录。"); }
        });
    }

    public void getSession(PluginCall call) {
        main.post(() -> {
            Link link = find(call, false);
            call.resolve(link != null ? link.status() : new JSObject());
        });
    }

    public void setLock(PluginCall call) {
        main.post(() -> {
            Link link = find(call, true);
            Boolean lock = call.getBoolean("locked");
            if (link == null || lock == null) {
                call.reject("蓝牙钥匙会话已失效。");
                return;
            }
            link.command(call, lock);
        });
    }

    public void disconnectKey(PluginCall call) {
        main.post(() -> {
            if (active != null && !active.background() && active.session.equals(call.getString("sessionId", ""))) active.close("蓝牙连接已关闭。");
            call.resolve();
        });
    }



    private void suspend() {
        cancelPending();
        foreground = false;
        if (active != null && !active.background()) active.close("蓝牙连接已关闭。");
    }

    private boolean permitted() {
        if (Build.VERSION.SDK_INT >= 31) return allowed(Manifest.permission.BLUETOOTH_SCAN) && allowed(Manifest.permission.BLUETOOTH_CONNECT);
        return allowed(Manifest.permission.ACCESS_FINE_LOCATION);
    }

    private boolean allowed(String permission) {
        return context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    // Bind enrollment to the same role and deadline even when a VIN is shared again.
    private long accessUntil(Credential key) {
        if (key.lease() != null) return key.paused() ? -1 : PairedPhone.validUntil(context,key);
        long until = currentGrant(context, key.account(), key.device(), key.vin(), key.sharedUntil() != null);
        return key.sharedUntil() == null || key.sharedUntil() == until ? until : -1;
    }

    private static long currentGrant(Context context, String account, String device, String vin, boolean shared) {
        try {
            if (context.getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE).contains("leapmore-backend")) return -1;
            var session = new JSONObject(LeapVaultPlugin.stored(context, "leapmotor-session"));
            return VehicleKeyGrant.grantUntil(session, account, device, vin, shared, System.currentTimeMillis());
        } catch (Exception ignored) { return -1; }
    }

    private Link find(PluginCall call, boolean requireSessionId) {
        checkAuthorization();
        var link = active;
        if (link == null || !foreground || !link.ready || !link.vin.equals(call.getString("vin"))
                || !(requireSessionId ? link.key.matchesGrant(call) : link.key.matches(call))) return null;
        return !requireSessionId || link.session.equals(call.getString("sessionId")) ? link : null;
    }

    private final class Link extends BluetoothGattCallback {
        final String vin, account, device, session;
        private final BluetoothLeScanner scanner;
        private Credential key;
        private final boolean restoring;
        private final VehicleKeyDiagnostics trace;
        private boolean configurationSent, configurationConfirmed;
        private String configurationIssue;
        private long configurationDeadline, authenticationDeadline;
        private final VehicleKeyProtocol.RecoveryPolicy recovery = new VehicleKeyProtocol.RecoveryPolicy();
        private boolean reconnectAuth, retryPending, stopRetry;
        private long authRetryDelay;
        private String issuedToken;
        private Runnable retryAuth;
        private final VehicleKeyProtocol protocol;
        private final VehicleKeyProtocol.Decoder decoder = new VehicleKeyProtocol.Decoder();
        private PluginCall connecting;
        private PluginCall sending;
        private final ScanCallback scans = new ScanCallback() {
            @Override public void onScanResult(int type, ScanResult result) { main.post(() -> discovered(result)); }
            @Override public void onScanFailed(int code) { main.post(() -> {
                if (active == Link.this && scanning) {
                    trace.note(Step.SCAN_FAILED, code);
                    close("蓝牙扫描失败，请稍后重试。");
                }
            }); }
        };
        private BluetoothGatt gatt;
        private BluetoothGattCharacteristic characteristic;
        private Runnable timeout;
        private byte[] outgoing;
        private int written, chunkSize = 20;
        private boolean scanning, discovering, authStarted, authenticated, ready, confirmed;
        private boolean target;
        private Boolean locked;
        private long lastCommand = -1500;

        Link(PluginCall call, BluetoothLeScanner scanner, Credential key, String session)
                throws GeneralSecurityException {
            this.connecting = call;
            this.scanner = scanner;
            this.key = key;
            this.vin = key.vin();
            this.account = key.account();
            this.device = key.device();
            this.session = session;
            restoring = call == null;
            protocol = new VehicleKeyProtocol(vin, key.publicKey(), key.card(), key.keyType());
            trace = new VehicleKeyDiagnostics(context, key.visibleAccount(), vin, restoring);
        }

        boolean background() { return configurationIssue == null && (restoring || ready); }

        void scan() {
            trace.note(Step.SCAN);
            scanning = true;
            var filter = new ScanFilter.Builder().setDeviceAddress(key.address()).setServiceUuid(new ParcelUuid(SERVICE)).build();
            scanner.startScan(Collections.singletonList(filter),
                new ScanSettings.Builder().setScanMode(restoring ? ScanSettings.SCAN_MODE_LOW_POWER : ScanSettings.SCAN_MODE_LOW_LATENCY).build(), scans);
            if (!restoring) after(20_000, () -> close("未发现本车的蓝牙信号，请靠近车辆后重试。"));
        }

        private void discovered(ScanResult result) {
            if (active != this || !scanning || (Build.VERSION.SDK_INT >= 26 && !result.isConnectable()) || !permitted()
                || !key.address().equals(result.getDevice().getAddress())) return;
            checkAuthorization();
            if (active != this) return;
            var record = result.getScanRecord();
            if (key.profile().minor() == null && record != null && record.getServiceUuids() != null) {
                for (ParcelUuid uuid : record.getServiceUuids()) {
                    String value = uuid.toString();
                    if (value.matches("000001[0-9a-f]{2}-0000-1000-8000-00805f9b34fb")) {
                        key = key.advertised(Integer.parseInt(value.substring(6, 8), 16));
                        break;
                    }
                }
            }
            trace.note(Step.FOUND);
            stopScan();
            openGatt(result.getDevice(), false);
        }

        void openGatt(BluetoothDevice peripheral, boolean autoConnect) {
            trace.note(Step.CONNECT);
            try {
                gatt = peripheral.connectGatt(context, autoConnect, this, BluetoothDevice.TRANSPORT_LE);
                if (gatt == null) throw new IllegalStateException();
                if (!autoConnect) after(15_000, () -> close("蓝牙连接超时，请靠近车辆后重试。"));
            } catch (RuntimeException e) { close("无法连接车辆蓝牙。"); }
        }

        private void stopScan() {
            if (!scanning) return;
            scanning = false;
            try { scanner.stopScan(scans); }
            catch (RuntimeException ignored) { /* Permission may have changed while scanning. */ }
        }

        @Override public void onConnectionStateChange(BluetoothGatt source, int status, int state) {
            onGatt(source, () -> {
                if (status != BluetoothGatt.GATT_SUCCESS || state == BluetoothProfile.STATE_DISCONNECTED) {
                    // A routine disconnect or an out-of-range scan is not a failed setup.
                    if (status != BluetoothGatt.GATT_SUCCESS && authStarted && !ready && radioReady()) connectionIssue = true;
                    trace.note(Step.LINK_LOST, status);
                    close("车辆蓝牙已断开。");
                } else if (state == BluetoothProfile.STATE_CONNECTED && !discovering) {
                    trace.note(Step.CONNECTED);
                    if (gatt.requestMtu(200)) after(2500, this::discoverServices);
                    else discoverServices();
                }
            });
        }

        @Override public void onMtuChanged(BluetoothGatt source, int mtu, int status) {
            onGatt(source, () -> {
                if (status == BluetoothGatt.GATT_SUCCESS && mtu >= 23) chunkSize = Math.min(mtu - 3, 160);
                discoverServices();
            });
        }

        private void discoverServices() {
            if (discovering) return;
            discovering = true;
            trace.note(Step.SERVICES);
            if (!gatt.discoverServices()) { close("无法读取车端蓝牙服务。"); return; }
            after(10_000, () -> close("读取车端蓝牙服务超时。"));
        }

        @Override public void onServicesDiscovered(BluetoothGatt source, int status) {
            onGatt(source, () -> {
                var service = status == BluetoothGatt.GATT_SUCCESS ? gatt.getService(SERVICE) : null;
                characteristic = service == null ? null : service.getCharacteristic(DATA);
                var descriptor = characteristic == null ? null : characteristic.getDescriptor(CCCD);
                if (descriptor == null || !gatt.setCharacteristicNotification(characteristic, true)) {
                    trace.note(Step.SERVICE_FAILED, status);
                    close("车辆未提供可用的蓝牙钥匙通知。");
                    return;
                }
                trace.note(Step.SUBSCRIBE);
                int properties = characteristic.getProperties();
                byte[] enabled = (properties & BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0
                    ? BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE : BluetoothGattDescriptor.ENABLE_INDICATION_VALUE;
                boolean accepted;
                if (Build.VERSION.SDK_INT >= 33) accepted = gatt.writeDescriptor(descriptor, enabled) == BluetoothStatusCodes.SUCCESS;
                else accepted = descriptor.setValue(enabled) && gatt.writeDescriptor(descriptor);
                if (!accepted) close("无法订阅车端蓝牙回执。");
                else after(8000, () -> close("订阅车端蓝牙回执超时。"));
            });
        }

        @Override public void onDescriptorWrite(BluetoothGatt source, BluetoothGattDescriptor descriptor, int status) {
            onGatt(source, () -> {
                if (!CCCD.equals(descriptor.getUuid()) || authStarted) return;
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    trace.note(Step.SUBSCRIBE_FAILED, status);
                    close("无法订阅车端蓝牙回执。"); return;
                }
                checkAuthorization();
                if (active != this) return;
                authStarted = true;
                authenticationDeadline = SystemClock.elapsedRealtime() + 12_000;
                after(12_000, () -> close("车端未确认蓝牙钥匙认证。"));
                reconnectAuth = key.reconnectToken() != null;
                sendAuthentication();
            });
        }

        private boolean currentBinding() {
            return active == this && configured != null && !configured.paused() && configured.lease() == key.lease()
                && configured.vin().equals(vin) && configured.account().equals(account) && configured.device().equals(device)
                && configured.address().equals(key.address()) && configured.proof().equals(key.proof());
        }

        private void sendAuthentication() {
            if (active != this || authenticated || outgoing != null) return;
            checkAuthorization();
            if (!currentBinding()) { close("蓝牙钥匙授权已失效。"); return; }
            if (SystemClock.elapsedRealtime() >= authenticationDeadline) { close("车端未确认蓝牙钥匙认证。"); return; }
            key = key.forAuthentication();
            boolean unlock = restoring && key.autoUnlock(), lock = restoring && key.autoLock();
            long seconds = System.currentTimeMillis() / 1000;
            try {
                if (reconnectAuth) {
                    trace.note(Step.RECONNECT_AUTH);
                    write(protocol.reconnect(key.reconnectToken(), account, key.modernCar(), unlock, lock,
                        configured.zone(), seconds, key.profile()));
                } else {
                    trace.note(Step.AUTH);
                    write(protocol.authenticate(key.template(), key.proof(), account, device, key.modernCar(),
                        unlock, lock, configured.zone(), seconds, key.profile()));
                }
            } catch (GeneralSecurityException | IllegalArgumentException e) { close("蓝牙钥匙证书无效。"); }
        }

        private void handleRejection(int code) {
            trace.note(Step.REJECTED, code);
            if (authenticated || retryPending) { authenticationFailed(code); return; }
            var next = recovery.rejected(reconnectAuth, code);
            if (next == VehicleKeyProtocol.Recovery.NONE) { authenticationFailed(code); return; }
            issuedToken = null;
            if (next == VehicleKeyProtocol.Recovery.FULL) {
                trace.note(Step.RECONNECT_FALLBACK, code);
                reconnectAuth = false;
                if (!currentBinding()) { close("蓝牙钥匙授权已失效。"); return; }
                // Discard only this invalid short-lived proof, never the regular certificate.
                try {
                    Credential saved = configured.withoutReconnect();
                    if (!configured.equals(Credential.read(context))) { close("本机钥匙记录已更新。"); return; }
                    Credential.save(context, saved);
                    configured = saved;
                    key = key.withoutReconnect();
                } catch (Exception e) { close("无法安全保存蓝牙钥匙。"); return; }
            } else trace.note(Step.AUTH_RETRY, code);
            retryPending = true;
            authRetryDelay = next == VehicleKeyProtocol.Recovery.FULL ? 0 : 1200;
            retryAuth = () -> {
                if (active != this || !retryPending || authenticated) return;
                retryPending = false;
                retryAuth = null;
                try { sendAuthentication(); }
                catch (RuntimeException e) { close("蓝牙钥匙认证重试失败。"); }
            };
            if (outgoing == null) scheduleAuthentication();
        }

        private void scheduleAuthentication() {
            // Never start a second frame before all GATT write callbacks of the first.
            main.postDelayed(retryAuth, authRetryDelay);
        }

        private void authenticationFailed(int code) {
            connectionIssue = stopRetry = true;
            String hint = switch (code) {
                case 3 -> "请核对钥匙授权";
                case 4 -> "请核对手机系统时间";
                case 8, 9 -> "请核对钥匙授权及协议版本";
                case 17 -> "车辆未及时响应，请稍后重试";
                default -> "请查看连接诊断";
            };
            close("车辆拒绝了蓝牙钥匙认证（" + code + "），" + hint + "。");
        }

        @Override public void onCharacteristicChanged(BluetoothGatt source, BluetoothGattCharacteristic value) {
            byte[] bytes = value.getValue();
            if (bytes != null) onCharacteristicChanged(source, value, bytes);
        }

        @Override public void onCharacteristicChanged(BluetoothGatt source, BluetoothGattCharacteristic value, byte[] bytes) {
            if (!DATA.equals(value.getUuid())) return;
            byte[] snapshot = bytes.clone();
            onGatt(source, () -> {
                if (!authStarted) return;
                try {
                    // A notification can carry several frames. Defer the transition
                    // to configuration until all replies already in flight are
                    // processed. None can acknowledge a command not yet written.
                    boolean awaitingAuth = !authenticated;
                    decoder.append(snapshot, this::receive);
                    if (active == this && awaitingAuth && authenticated) finish();
                }
                catch (GeneralSecurityException | IllegalArgumentException e) { close("车端蓝牙回执无法验证。"); }
            });
        }

        private void receive(VehicleKeyProtocol.Frame frame) throws GeneralSecurityException {
            if (active != this) return;
            if (frame.event() == -1) {
                String reply = protocol.response(frame.payload());
                if (frame.startedBeforeRequest() && !reply.startsWith("1;")) return;
                if (!authenticated && !retryPending && VehicleKeyProtocol.acceptsAuthentication(reply)) {
                    if (SystemClock.elapsedRealtime() >= authenticationDeadline) { close("车端未确认蓝牙钥匙认证。"); return; }
                    trace.note(Step.AUTHENTICATED);
                    locked = VehicleKeyProtocol.lockState(reply);
                    authenticated = true;
                } else if (authenticated && !ready && configurationIssue == null && reply.startsWith("1;")) {
                    String token = VehicleKeyProtocol.receivedToken(reply);
                    if (token != null) issuedToken = token;
                } else if (configurationSent && !ready && VehicleKeyProtocol.acceptsConfiguration(reply)) {
                    if (configurationIssue != null || SystemClock.elapsedRealtime() >= configurationDeadline) return;
                    trace.note(Step.CONFIGURED);
                    configurationConfirmed = true;
                    finish();
                } else if (configurationSent && !ready && VehicleKeyProtocol.isConfigurationReply(reply)) {
                    configurationFailed("rejected");
                }
            } else if (frame.rejectionCode() >= 0 && (!ready || sending != null)) {
                if (configurationSent && !ready) {
                    trace.note(Step.REJECTED, frame.rejectionCode());
                    configurationFailed("rejected");
                } else if (!ready) handleRejection(frame.rejectionCode());
                else {
                    trace.note(Step.REJECTED, frame.rejectionCode());
                    PluginCall rejected = sending;
                    sending = null;
                    rejected.reject("车辆拒绝了蓝牙指令。");
                    close("车辆拒绝了蓝牙指令。");
                }
            } else if (frame.event() == 3 && frame.payload().length >= 2) {
                // A proximity event is neither proof of authentication nor a lock/config acknowledgement.
                trace.note(Step.AREA_EVENT);
            } else if (ready && frame.event() == 2 && frame.payload().length >= 3) {
                int action = frame.payload()[2];
                if (action != 1 && action != 2) return;
                locked = action == 2;
                if (sending != null && frame.confirms(target)) {
                    confirmed = true;
                    finish();
                } else publish("lockStateChanged", readback());
            }
        }

        private void configurationFailed(String reason) {
            if (active != this || ready || !configurationSent) return;
            configurationConfirmed = false;
            if (configurationIssue == null) {
                configurationIssue = reason;
                trace.note(Step.CONFIG_PENDING);
            }
            if (outgoing != null) {
                if ("timeout".equals(reason)) close("车辆未确认自动解闭锁设置，请重新连接。");
                return;
            }
            try { finish(); }
            catch (GeneralSecurityException e) { close("无法确认自动解闭锁设置。"); }
        }

        void command(PluginCall call, boolean lock) {
            long now = SystemClock.elapsedRealtime();
            if (sending != null || now - lastCommand < 1500) {
                call.reject("上一条蓝牙指令尚未结束，请稍后重试。");
                return;
            }
            try {
                byte[] frame = protocol.command(lock, System.currentTimeMillis() / 1000);
                sending = call;
                target = lock;
                confirmed = false;
                lastCommand = now;
                after(6000, () -> close("车辆未确认蓝牙操作。"));
                write(frame);
            } catch (GeneralSecurityException | RuntimeException e) {
                if (sending == null) call.reject("蓝牙指令准备失败。");
                else close("车辆未确认蓝牙操作。");
            }
        }

        private void write(byte[] frame) {
            decoder.beginRequest();
            outgoing = frame;
            written = 0;
            writeChunk();
        }

        private void writeChunk() {
            int end = Math.min(written + chunkSize, outgoing.length);
            byte[] chunk = Arrays.copyOfRange(outgoing, written, end);
            int type = (characteristic.getProperties() & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0
                ? BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT : BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE;
            boolean accepted;
            if (Build.VERSION.SDK_INT >= 33) accepted = gatt.writeCharacteristic(characteristic, chunk, type) == BluetoothStatusCodes.SUCCESS;
            else {
                characteristic.setWriteType(type);
                accepted = characteristic.setValue(chunk) && gatt.writeCharacteristic(characteristic);
            }
            if (!accepted) { close("蓝牙写入失败。"); return; }
            written = end;
        }

        @Override public void onCharacteristicWrite(BluetoothGatt source, BluetoothGattCharacteristic value, int status) {
            onGatt(source, () -> {
                if (!DATA.equals(value.getUuid()) || outgoing == null) return;
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    trace.note(Step.WRITE_FAILED, status);
                    close("蓝牙写入失败。");
                }
                else if (written < outgoing.length) writeChunk();
                else {
                    Arrays.fill(outgoing, (byte) 0);
                    outgoing = null;
                    try { finish(); }
                    catch (GeneralSecurityException e) { close("无法加密自动解闭锁设置。"); }
                }
            });
        }

        private void finish() throws GeneralSecurityException {
            if (outgoing != null) return;
            if (retryPending) { scheduleAuthentication(); return; }
            if (!ready && authenticated) {
                checkAuthorization();
                if (!currentBinding()) { close("蓝牙钥匙授权已失效。"); return; }
                if (!configurationSent) {
                    trace.note(Step.CONFIG);
                    configurationSent = true;
                    key = key.withZone(configured.zone());
                    byte[] frame = protocol.configuration(key.autoUnlock(), key.autoLock(), key.modernCar(), key.minor(), key.zone(),
                        System.currentTimeMillis() / 1000, key.profile());
                    configurationDeadline = SystemClock.elapsedRealtime() + 8000;
                    after(8000, () -> configurationFailed("timeout"));
                    write(frame);
                    return;
                }
                if (configurationIssue == null && SystemClock.elapsedRealtime() >= configurationDeadline) {
                    configurationFailed("timeout");
                    return;
                }
                if (!configurationConfirmed && configurationIssue == null) return;
                cancelTimeout();
                if (!saveBinding(configurationConfirmed)) {
                    stopRetry = true;
                    close("无法安全保存蓝牙钥匙。");
                    return;
                }
                if (configurationConfirmed) {
                    ensureService();
                    trace.note(Step.READY);
                } else {
                    // Manual commands remain available only in the foreground.
                    if (!foreground) { close("车辆未确认自动解闭锁设置，请在前台重试。"); return; }
                }
                ready = true;
                connectionIssue = false;
                trace.save();
                reconnectDelay = 5_000;
                if (connecting != null) {
                    connecting.resolve(status());
                    connecting = null;
                }
                publish("sessionChanged", new JSObject());
            } else if (sending != null && confirmed) {
                cancelTimeout();
                sending.resolve(readback());
                sending = null;
            }
        }

        private boolean saveBinding(boolean confirmed) {
            if (!currentBinding() || accessUntil(key) < 0) return false;
            String token = issuedToken == null ? key.reconnectToken() : issuedToken;
            Credential updated = key.authenticated(configured.zone(), confirmed, token);
            if (!updated.equals(configured)) {
                if (!configured.equals(Credential.read(context))) return false;
                try { Credential.save(context, updated); }
                catch (Exception e) { return false; }
                configured = updated;
            }
            key = updated;
            issuedToken = null;
            if (!confirmed && (serviceRunning || serviceRequested)) {
                serviceRequested = false;
                VehicleKeyService.stop(context);
            }
            return true;
        }

        JSObject status() {
            JSObject state = key.status();
            if (configurationIssue != null) state.put("configurationIssue", configurationIssue);
            return readback().put("connected", true).put("authenticated", true)
                .put("features", new JSArray(Collections.singletonList("key"))).put("passiveKey", state);
        }

        JSObject readback() {
            return new JSObject().put("sessionId", session).put("vin", vin).put("accountId", key.visibleAccount())
                .put("locked", locked == null ? JSONObject.NULL : locked);
        }

        private void onGatt(BluetoothGatt source, Runnable action) {
            main.post(() -> {
                if (active != this || source != gatt) return;
                // Handler deadlines pause in deep sleep. Recheck the wall clock on wake.
                if (shareExpiresAt > 0 && System.currentTimeMillis() >= shareExpiresAt) {
                    checkAuthorization();
                    if (active != this) return;
                }
                try { action.run(); }
                catch (RuntimeException e) { close("车辆蓝牙连接失败。"); }
            });
        }

        private void cancelTimeout() {
            if (timeout != null) main.removeCallbacks(timeout);
            timeout = null;
        }

        private void after(long delay, Runnable action) {
            cancelTimeout();
            timeout = () -> { if (active == this) action.run(); };
            main.postDelayed(timeout, delay);
        }

        void close(String detail) {
            if (active != this) return;
            if (configurationSent && !ready && !stopRetry && currentBinding()) {
                // A write failure cannot tell us which settings reached the vehicle.
                // Keep the authorized key and require explicit resynchronization.
                if (!saveBinding(false)) {
                    stopRetry = true;
                    connectionIssue = true;
                }
            }
            trace.end(detail);
            active = null;
            if (configured == null) watchExpiry(0);
            cancelTimeout();
            if (retryAuth != null) main.removeCallbacks(retryAuth);
            retryAuth = null;
            issuedToken = null;
            stopScan();
            if (gatt != null) try { gatt.close(); } catch (RuntimeException ignored) {}
            protocol.close();
            if (outgoing != null) Arrays.fill(outgoing, (byte) 0);
            if (connecting != null) connecting.reject(detail);
            if (sending != null) sending.reject("蓝牙指令结果未确认，请先核对车辆锁状态。");
            connecting = null;
            sending = null;
            if (!stopRetry) retry();
            publish("sessionChanged", new JSObject());
        }
    }

    record Credential(String vin, String account, String device, String address, String publicKey,
                              String card, String template, String proof, boolean modernCar, int minor,
                              boolean autoUnlock, boolean autoLock, Long sharedUntil, boolean pending, int keyType,
                              Zone zone, Zone appliedZone, boolean paused, PairedKeyGrant.Lease lease,
                              Profile profile, boolean configurationPending, String reconnectToken) {
        Credential(String vin, String account, String device, String address, String publicKey, String card,
                   String template, String proof, boolean modernCar, int minor, boolean autoUnlock, boolean autoLock,
                   Long sharedUntil, boolean pending, int keyType, Zone zone, Zone appliedZone, boolean paused, PairedKeyGrant.Lease lease) {
            this(vin, account, device, address, publicKey, card, template, proof, modernCar, minor, autoUnlock,
                autoLock, sharedUntil, pending, keyType, zone, appliedZone, paused, lease, Profile.DEFAULT, false, null);
        }

        Credential {
            if (profile.minor() != null) minor = profile.minor();
            reconnectToken = pending || configurationPending || paused || !profile.button()
                ? null : VehicleKeyProtocol.reconnectToken(reconnectToken);
        }

        @Override public String toString() { return "Credential(redacted)"; }

        static Profile profile(JSONObject issued) {
            Object minor = issued.opt("protocolMinor");
            Integer value = minor instanceof Number n && n.doubleValue() == n.intValue() ? n.intValue() : null;
            return new Profile(value, issued.optString("calibration", null), Boolean.TRUE.equals(issued.opt("legacyBleFormat")));
        }
        Credential(String vin, String account, String device, String address, String publicKey, String card,
                   String template, String proof, boolean modernCar, int minor, boolean autoUnlock, boolean autoLock,
                   Long sharedUntil, boolean pending, int keyType, Zone zone, Zone appliedZone, boolean paused) {
            this(vin, account, device, address, publicKey, card, template, proof, modernCar, minor, autoUnlock,
                autoLock, sharedUntil, pending, keyType, zone, appliedZone, paused, null);
        }
        static final String STORE = "native-bluetooth-key";

        static Credential fromCall(Context context, PluginCall call) {
            String vin = call.getString("vin", "");
            String account = call.getString("accountId", "");
            String device = call.getString("deviceId", "");
            String address = call.getString("address", "");
            Integer type = call.getInt("keyType");
            Zone zone = Zone.parse(call.getString("zone", "default"));
            if (!vin.matches("[A-HJ-NPR-Z0-9]{17}") || !account.matches("[a-zA-Z0-9_-]{1,80}")
                || !device.matches("[a-zA-Z0-9_-]{1,128}") || !BluetoothAdapter.checkBluetoothAddress(address)
                || type == null || !VehicleKeyProtocol.supports(type) || zone == null) return null;
            boolean modern = Boolean.TRUE.equals(call.getBoolean("modernCar", false));
            Long sharedUntil = Boolean.TRUE.equals(call.getBoolean("sharedKey", false))
                ? currentGrant(context, account, device, vin, true) : null;
            if (sharedUntil != null && sharedUntil < 0) return null;
            Profile profile = profile(call.getData());
            return new Credential(vin, account, device, address, call.getString("ecdhPublicKey", ""),
                call.getString("passwordCard", ""), call.getString("plainText", ""), call.getString("signResult", ""),
                modern, modern ? 9 : 8, Boolean.TRUE.equals(call.getBoolean("autoUnlock", false)),
                Boolean.TRUE.equals(call.getBoolean("autoLock", false)), sharedUntil, true, type, zone, Zone.DEFAULT, false,
                null, profile, false, null);
        }

        void validate() throws GeneralSecurityException {
            if (template.length() > 4096 || template.split(";", -1).length < 6 || proof.length() > 4096
                    || Base64.decode(proof, Base64.DEFAULT).length == 0) {
                throw new GeneralSecurityException("Invalid certificate");
            }
            // Validate the same material used by a live session, without transmitting anything.
            try (var ignored = new VehicleKeyProtocol(vin, publicKey, card, keyType)) { }
        }

        String visibleAccount() { return lease == null ? account : lease.scope(); }
        boolean matches(PluginCall call) {
            return visibleAccount().equals(call.getString("accountId")) && vin.equals(call.getString("vin"));
        }
        boolean matchesGrant(PluginCall call) {
            return matches(call) && (lease == null || lease.grantId().equals(call.getString("grantId")));
        }
        // Connection lifetime is independent of the vehicle's automatic lock settings.
        boolean waitForVehicle() { return !paused && !configurationPending; }
        boolean restoreOnRestart() { return waitForVehicle() && !pending && (autoUnlock || autoLock); }
        Credential pause() {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar, minor,
                autoUnlock, autoLock, sharedUntil, pending, keyType, zone, appliedZone, true, lease, profile, configurationPending, null);
        }
        Credential withLease(PairedKeyGrant.Lease renewed) {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar, minor,
                autoUnlock, autoLock, sharedUntil, pending, keyType, zone, appliedZone, paused, renewed, profile, configurationPending,
                lease != null && renewed != null && lease.grantId().equals(renewed.grantId())
                    && lease.scope().equals(renewed.scope()) && lease.ref().equals(renewed.ref())
                    && lease.binding().equals(renewed.binding()) && lease.installation().equals(renewed.installation())
                    ? reconnectToken : null);
        }
        Credential withMode(PluginCall call) {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar, minor,
                Boolean.TRUE.equals(call.getBoolean("autoUnlock", false)), Boolean.TRUE.equals(call.getBoolean("autoLock", false)),
                sharedUntil, pending, keyType, zone, appliedZone, paused, lease, profile, configurationPending, reconnectToken);
        }
        Credential withMinor(int value) {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar,
                value, autoUnlock, autoLock, sharedUntil, pending, keyType, zone, appliedZone, paused, lease,
                profile, configurationPending, value == minor ? reconnectToken : null);
        }
        Credential advertised(int value) {
            // Never reinterpret a working legacy binding on a later scan. The
            // only negotiated formats for new keys are the supported 1.8/1.9.
            if (profile.minor() != null || profile.legacy() || !pending || (value != 8 && value != 9)) return this;
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar,
                value, autoUnlock, autoLock, sharedUntil, pending, keyType, zone, appliedZone, paused, lease,
                new Profile(value, profile.calibration()), configurationPending, null);
        }
        Credential forAuthentication() {
            // Only a new key without a known cloud or advertised version needs a model fallback.
            return advertised(modernCar ? 9 : 8);
        }
        Credential withZone(Zone value) {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar,
                minor, autoUnlock, autoLock, sharedUntil, pending, keyType, value, appliedZone, paused, lease,
                profile, configurationPending, reconnectToken);
        }
        Credential confirmed(Zone desiredZone) {
            return authenticated(desiredZone, true, reconnectToken);
        }
        Credential withoutReconnect() {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar,
                minor, autoUnlock, autoLock, sharedUntil, pending, keyType, zone, appliedZone, paused, lease,
                profile, configurationPending, null);
        }
        Credential authenticated(Zone desiredZone, boolean confirmed, String token) {
            return new Credential(vin, account, device, address, publicKey, card, template, proof, modernCar,
                minor, autoUnlock, autoLock, sharedUntil, false, keyType, desiredZone, confirmed ? zone : appliedZone,
                paused, lease, profile, !confirmed, token);
        }
        JSObject status() {
            var result = new JSObject().put("vin", vin).put("accountId", visibleAccount()).put("enabled", !paused).put("paused", paused)
                .put("pending", !paused && pending)
                .put("configurationPending", !paused && configurationPending)
                .put("autoUnlock", autoUnlock).put("autoLock", autoLock)
                .put("zone", zone.value).put("zonePending", !paused && zone != appliedZone);
            if (lease != null && !paused) result.put("grantId",lease.grantId()).put("validUntil",lease.validUntil());
            return result;
        }

        static Credential read(Context context) {
            try {
                return decode(new JSONObject(LeapVaultPlugin.stored(context, STORE)));
            } catch (Exception ignored) { return null; }
        }
        static Credential decode(JSONObject json) throws org.json.JSONException {
            int type = json.has("keyType") ? json.getInt("keyType") : VehicleKeyProtocol.ECC;
            if (!VehicleKeyProtocol.supports(type)) throw new org.json.JSONException("Unsupported Bluetooth key type");
            Zone zone = Zone.parse(json.optString("zone", "default"));
            Zone applied = Zone.parse(json.optString("appliedZone", "default"));
            if (zone == null || applied == null) throw new org.json.JSONException("Unsupported sensing zone");
            if (json.has("paused") && !(json.opt("paused") instanceof Boolean)) throw new org.json.JSONException("Invalid paused state");
            if (json.has("configurationPending") && !(json.opt("configurationPending") instanceof Boolean))
                throw new org.json.JSONException("Invalid configuration state");
            PairedKeyGrant.Lease lease = null;
            if (json.has("approval")) {
                try { lease = PairedKeyGrant.Lease.decode(json.getJSONObject("approval")); }
                catch (Exception ignored) { throw new org.json.JSONException("Invalid pairing approval"); }
            }
            return new Credential(json.getString("vin"), json.getString("account"), json.getString("device"),
                json.getString("address"), json.getString("publicKey"), json.getString("card"), json.getString("template"),
                json.getString("proof"), json.getBoolean("modernCar"), json.getInt("minor"), json.getBoolean("autoUnlock"),
                json.getBoolean("autoLock"), json.has("sharedUntil") ? json.getLong("sharedUntil") : null,
                json.optBoolean("pending", false), type, zone, applied, json.optBoolean("paused", false), lease, profile(json),
                json.optBoolean("configurationPending", false), json.optString("reconnectToken", null));
        }
        JSONObject encode() throws org.json.JSONException {
            return new JSONObject().put("vin", vin).put("account", account).put("device", device)
                .put("address", address).put("publicKey", publicKey).put("card", card).put("template", template)
                .put("proof", proof).put("modernCar", modernCar).put("minor", minor).put("pending", pending).put("keyType", keyType)
                .put("autoUnlock", autoUnlock).put("autoLock", autoLock).put("sharedUntil", sharedUntil)
                .put("zone", zone.value).put("appliedZone", appliedZone.value).put("paused", paused)
                .put("configurationPending", configurationPending).put("reconnectToken", reconnectToken)
                .put("protocolMinor", profile.minor()).put("calibration", profile.calibration())
                .put("legacyBleFormat", profile.legacy() ? Boolean.TRUE : null)
                .put("approval", lease == null ? null : lease.encode());
        }
        static void save(Context context, Credential key) throws Exception {
            LeapVaultPlugin.store(context, STORE, key.encode().toString());
        }
        static boolean remove(Context context) {
            return context.getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE).edit().remove(STORE).commit();
        }
    }
}
