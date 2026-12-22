package com.leapmore.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.spec.ECGenParameterSpec;
import org.json.JSONObject;

// One proof-of-possession key per installed Android app. No key export,
// backend login session or direct account is used for pairing.
final class PairedPhone {
    private static final String ALIAS = "leapmore.paired.approval.v1";
    private PairedPhone() {}

    static synchronized String registration(boolean create) throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (create && !keys.containsAlias(ALIAS)) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256).build());
            generator.generateKeyPair();
        }
        return Base64.encodeToString(keys.getCertificate(ALIAS).getPublicKey().getEncoded(), Base64.NO_WRAP);
    }

    static String installation(String registration) throws Exception {
        return PairedKeyGrant.digest(Base64.decode(registration, Base64.NO_WRAP)).substring(0, 32);
    }

    private static PrivateKey signer() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        return (PrivateKey)keys.getKey(ALIAS, null);
    }

    static PairedKeyGrant.Pair pairing(Context context, String scope, String ref, String vin) throws Exception {
        PairedKeyGrant.check(!context.getSharedPreferences("leapmore.vault", Context.MODE_PRIVATE).contains("leapmotor-session"));
        String stored = LeapVaultPlugin.stored(context, "leapmore-backend");
        return PairedKeyGrant.paired(new JSONObject(stored), scope, ref, vin, System.currentTimeMillis());
    }

    static long validUntil(Context context, VehicleKeyConnection.Credential key) {
        try {
            PairedKeyGrant.Lease lease = key.lease();
            PairedKeyGrant.Pair pair = pairing(context,lease.scope(),lease.ref(),key.vin());
            return pair.sameRole(key.sharedUntil()) && lease.active(pair, installation(registration(false)),
                System.currentTimeMillis()) ? lease.validUntil() : -1;
        } catch (Exception ignored) { return -1; }
    }

    static PairedKeyGrant.Lease renew(Context context, VehicleKeyConnection.Credential original, JSONObject status)
            throws Exception {
        var lease = original.lease();
        long now = System.currentTimeMillis();
        if (original.paused() || !lease.due(status, now)) return null;
        var pair = pairing(context,lease.scope(),lease.ref(),original.vin());
        String registration = registration(false);
        String install = installation(registration);
        PairedKeyGrant.check(pair.sameRole(original.sharedUntil()) && lease.active(pair,install,now));
        var request = new PairedKeyGrant.Pending(pair,java.util.UUID.randomUUID().toString(),"continue",
            java.util.UUID.randomUUID().toString(),now);
        JSONObject response = BackendTransport.phoneContinuation(context,request,lease.grantId());
        long deadline = lease.renewalLimit(request,response,System.currentTimeMillis());
        String receipt = response.getString("receipt_id");
        JSONObject reply = redeem(context,request,receipt,lease.grantId(),pair.previous(receipt,registration,original.account()));
        long finish = System.currentTimeMillis();
        PairedKeyGrant.check(lease.active(pair,install,finish));
        return request.accept(reply,receipt,lease.grantId(),deadline,registration,install,original.account(),finish);
    }

    static JSONObject redeem(Context context, PairedKeyGrant.Pending pending, String receipt, String grant,
                             String previous) throws Exception {
        PairedKeyGrant.Pair pair = pending.pair();
        PairedEnvelope envelope = new PairedEnvelope();
        JSONObject proof = envelope.proof(pending, receipt, grant, previous, signer());
        PairedKeyGrant.check(pair.equals(pairing(context, pair.scope(), pair.ref(), pair.vin())));
        pending.validate(System.currentTimeMillis());
        JSONObject reply = BackendTransport.phoneRequest(context, pair.scope(), pair.ref(), pair.vin(), true, proof);
        PairedKeyGrant.check(pair.equals(pairing(context, pair.scope(), pair.ref(), pair.vin())));
        return envelope.open(reply);
    }
}
