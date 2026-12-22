package com.leapmore.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.hardware.fingerprint.FingerprintManager;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "LeapVault")
public class LeapVaultPlugin extends Plugin {
    private static final ExecutorService sessions = Executors.newSingleThreadExecutor();
    private static final String ALIAS = "leapmore.vault.v1";
    private static final String BIOMETRIC_PREFIX = "remote-control-biometric:";
    private static final String NATIVE_BLUETOOTH_KEY = "native-bluetooth-key";

    private SharedPreferences storage() {
        return getContext().getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE);
    }

    private static synchronized SecretKey key() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (keys.containsAlias(ALIAS)) return (SecretKey) keys.getKey(ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return generator.generateKey();
    }

    @PluginMethod
    public synchronized void set(PluginCall call) {
        String id = call.getString("key"), value = call.getString("value");
        if (id == null || value == null || NATIVE_BLUETOOTH_KEY.equals(id)) { call.reject("参数不完整"); return; }
        if ("leapmore-backend".equals(id)) {
            // Recheck on the BLE queue before switching or refreshing a pairing.
            getActivity().runOnUiThread(() -> {
                if (!VehicleKeyConnection.shared(getContext()).beforeBackendWrite(value)) {
                    call.reject("无法安全暂停直连蓝牙钥匙，请解锁手机后重试。");
                    return;
                }
                save(call, id, value);
            });
            return;
        }
        save(call, id, value);
    }

    private void save(PluginCall call, String id, String value) {
        try {
            store(getContext(), id, value);
            if ("leapmore-backend".equals(id)) LeapRecordingService.pairingChanged(getContext(), false);
            call.resolve();
        } catch (Exception ignored) { call.reject("安全存储写入失败"); }
    }

    @PluginMethod
    public synchronized void get(PluginCall call) {
        String id = call.getString("key");
        if (id == null || NATIVE_BLUETOOTH_KEY.equals(id) || id.startsWith(BIOMETRIC_PREFIX)) { call.reject("无法读取安全存储"); return; }
        read(call, id);
    }

    private synchronized void read(PluginCall call, String id) {
        try {
            String decoded = stored(getContext(), id);
            if (decoded == null) call.resolve(); else call.resolve(new JSObject().put("value", decoded));
        } catch (Exception ignored) { call.reject("安全存储读取失败"); }
    }

    static synchronized void store(Context context, String id, String value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        cipher.updateAAD(id.getBytes(StandardCharsets.UTF_8));
        String encoded = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + "."
            + Base64.encodeToString(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        if (!context.getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE).edit().putString(id, encoded).commit()) throw new IllegalStateException();
    }

    static synchronized boolean replaceSession(Context context, String previous, String next) {
        try {
            if (!previous.equals(stored(context, "leapmotor-session"))) return false;
            store(context, "leapmotor-session", next);
            return true;
        } catch (Exception ignored) { return false; }
    }

    static synchronized String stored(Context context, String id) throws Exception {
        String value = context.getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE).getString(id, null);
        if (value == null) return null;
        return decode(id, value, key());
    }

    private static String decode(String id, String value, SecretKey vaultKey) throws Exception {
        String[] fragments = value.split("\\.", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, vaultKey, new GCMParameterSpec(128, Base64.decode(fragments[0], Base64.NO_WRAP)));
        cipher.updateAAD(id.getBytes(StandardCharsets.UTF_8));
        return new String(cipher.doFinal(Base64.decode(fragments[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void pausedKeyStatus(PluginCall call) {
        String status = "unknown";
        try {
            if (call.getData().opt("scope") instanceof String scope && call.getData().opt("vehicleId") instanceof String vehicle) {
                status = pausedStatus(storage(), scope, vehicle);
            }
        } catch (Exception ignored) { /* Never return vault errors or metadata to the caller. */ }
        call.resolve(new JSObject().put("status", status));
    }

    private static synchronized String pausedStatus(SharedPreferences vault, String scope, String vehicle) throws Exception {
        if (vault.contains("leapmotor-session")) return "unknown";
        String backend = vault.getString("leapmore-backend", null);
        if (backend == null) return "unknown";
        // This diagnostic must never call key(), which can provision a missing alias.
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (!(keys.getKey(ALIAS, null) instanceof SecretKey existing)) return "unknown";
        JSONObject pairing = new JSONObject(decode("leapmore-backend", backend, existing));
        return PausedKeyStatus.check(scope, vehicle, pairing, BackendTransport::isLANBase, () -> {
            String saved = vault.getString(NATIVE_BLUETOOTH_KEY, null);
            return saved == null ? null : new JSONObject(decode(NATIVE_BLUETOOTH_KEY, saved, existing));
        }, System.currentTimeMillis());
    }

    @PluginMethod
    public void credentials(PluginCall call) {
        sessions.execute(() -> {
            try {
                JSONObject s = RecorderCloud.session(getContext(), call.getString("account", ""),
                    call.getString("device", ""), call.getString("rejectedCar", ""),
                    call.getBoolean("checkAccount", false), call.getString("rejectedAccount", ""));
                call.resolve(JSObject.fromJSONObject(s));
            } catch (RecorderCloud.Failure e) {
                call.reject("车辆会话不可用", e.kind, e.details());
            } catch (Exception e) {
                call.reject("暂时无法续期，请稍后重试", "transient");
            }
        });
    }
    @PluginMethod
    public void rememberVehicles(PluginCall call) {
        try {
            synchronized (LeapVaultPlugin.class) {
                String raw = LeapVaultPlugin.stored(getContext(), "leapmotor-session");
                if (raw != null) {
                    JSONObject s = new JSONObject(raw);
                    if (s.getString("deviceId").equals(call.getString("device"))
                        && s.getJSONObject("account").getString("userId").equals(call.getString("account"))) {
                        if (!LeapVaultPlugin.replaceSession(
                                getContext(), raw, s.put("vehicles", call.getArray("vehicles")).toString()))
                            throw new IllegalStateException();
                    }
                }
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("无法保存车辆列表");
        }
    }

    @SuppressWarnings("deprecation")
    private boolean hasBiometrics() {
        if (Build.VERSION.SDK_INT < 28) return false;
        if (Build.VERSION.SDK_INT >= 30) {
            BiometricManager manager = getContext().getSystemService(BiometricManager.class);
            return manager != null && manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                == BiometricManager.BIOMETRIC_SUCCESS;
        }
        FingerprintManager manager = getContext().getSystemService(FingerprintManager.class);
        return manager != null && manager.isHardwareDetected() && manager.hasEnrolledFingerprints();
    }

    @PluginMethod
    public void biometricsAvailable(PluginCall call) {
        call.resolve(new JSObject().put("available", hasBiometrics()));
    }

    @PluginMethod
    public void getWithBiometrics(PluginCall call) {
        String id = call.getString("key");
        if (id == null || !id.startsWith(BIOMETRIC_PREFIX)) { call.reject("无法读取操作密码"); return; }
        if (!storage().contains(id)) { call.resolve(); return; }
        if (Build.VERSION.SDK_INT < 28 || !hasBiometrics()) { call.reject("本机生物识别不可用"); return; }
        getActivity().runOnUiThread(() -> {
            var executor = getActivity().getMainExecutor();
            var finished = new AtomicBoolean();
            Runnable reject = () -> {
                if (finished.compareAndSet(false, true)) call.reject("生物识别未通过");
            };
            String action = call.getString("action", "");
            var prompt = new BiometricPrompt.Builder(getActivity()).setTitle(action.isEmpty() ? "验证身份以控车" : "验证后" + action)
                .setNegativeButton("改用操作密码", executor, (dialog, which) -> reject.run());
            if (Build.VERSION.SDK_INT >= 30) prompt.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG);
            try {
                var cancellation = new CancellationSignal();
                prompt.build().authenticate(cancellation, executor, new BiometricPrompt.AuthenticationCallback() {
                    @Override public void onAuthenticationFailed() {
                        // Stop the system retry before showing the operation PIN.
                        if (finished.compareAndSet(false, true)) {
                            cancellation.cancel();
                            call.reject("生物识别未通过");
                        }
                    }
                    @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        if (finished.compareAndSet(false, true)) read(call, id);
                    }
                    @Override public void onAuthenticationError(int code, CharSequence message) {
                        if (code == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED || code == BiometricPrompt.BIOMETRIC_ERROR_CANCELED) {
                            if (finished.compareAndSet(false, true)) call.reject("已取消验证", "BIOMETRIC_CANCELLED");
                        } else reject.run();
                    }
                });
            } catch (RuntimeException ignored) { call.reject("本机生物识别不可用"); }
        });
    }

    @PluginMethod
    public synchronized void remove(PluginCall call) {
        String id = call.getString("key");
        if (id == null || NATIVE_BLUETOOTH_KEY.equals(id)) { call.reject("参数不完整"); return; }
        synchronized (LeapVaultPlugin.class) {
            var edit = storage().edit().remove(id);
            // Explicit direct sign-out also forgets a paused key. The backend
            // handoff already paused it and must leave its encrypted record alone.
            if ("leapmotor-session".equals(id) && !storage().contains("leapmore-backend")) edit.remove(NATIVE_BLUETOOTH_KEY);
            if (!edit.commit()) { call.reject("安全存储删除失败"); return; }
        }
        if ("leapmore-backend".equals(id)) getActivity().runOnUiThread(() -> {
            LeapRecordingService.pairingChanged(getContext(), true);
            call.resolve();
        });
        else call.resolve();
    }
}
