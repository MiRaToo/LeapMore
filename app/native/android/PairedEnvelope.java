package com.leapmore.app;

import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.MGF1ParameterSpec;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

import static com.leapmore.app.PairedKeyGrant.check;

// A new delivery recipient for each operation. Neither the approved
// content nor this temporary private key goes through the Capacitor bridge.
final class PairedEnvelope {
    private static final int URL = Base64.NO_WRAP | Base64.NO_PADDING | Base64.URL_SAFE;
    private final KeyPair recipient;
    private boolean opened;

    PairedEnvelope() throws Exception {
        KeyPairGenerator gen = KeyPairGenerator.getInstance("RSA");
        gen.initialize(2048);
        recipient = gen.generateKeyPair();
    }

    JSONObject proof(PairedKeyGrant.Pending pending, String receipt, String grant, String previous,
                     PrivateKey installationKey) throws Exception {
        check(PairedKeyGrant.uuid(receipt) && PairedKeyGrant.uuid(grant));
        String target = Base64.encodeToString(recipient.getPublic().getEncoded(), Base64.NO_WRAP);
        String transcript = "LeapMore/C10/1\n" + pending.purpose() + "\n" + pending.request() + "\n" + grant
            + "\n" + receipt + "\n" + previous + "\n" + target;
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(installationKey);
        signer.update(transcript.getBytes(StandardCharsets.US_ASCII));
        return new JSONObject().put("vehicle_ref", pending.pair().ref()).put("purpose", pending.purpose())
            .put("request_id", pending.request()).put("grant_id", grant).put("receipt_id", receipt)
            .put("previous", previous).put("recipient",target)
            .put("signature", Base64.encodeToString(signer.sign(), Base64.NO_WRAP));
    }

    private static byte[] decode(String value) throws Exception {
        byte[] raw = Base64.decode(value, URL);
        check(value.equals(Base64.encodeToString(raw, URL)));
        return raw;
    }

    // The only accepted mode is compact JWE using RSA-OAEP-256 with
    // SHA-256 for MGF1 and A256GCM with the protected header as AAD.
    synchronized JSONObject open(JSONObject reply) throws Exception {
        check(!opened && reply.length()==1 && reply.opt("sealed") instanceof String);
        opened = true;
        String payload = reply.getString("sealed");
        check(payload.length()<=48*1024);
        String[] compact = payload.split("\\.", -1);
        check(compact.length==5 && new String(decode(compact[0]),StandardCharsets.US_ASCII)
            .equals("{\"alg\":\"RSA-OAEP-256\",\"enc\":\"A256GCM\"}"));
        byte[] iv=decode(compact[2]), data=decode(compact[3]), tag=decode(compact[4]);
        check(iv.length==12 && tag.length==16 && data.length<=32768);
        Cipher wrap=Cipher.getInstance("RSA/ECB/OAEPPadding");
        wrap.init(Cipher.DECRYPT_MODE, recipient.getPrivate(),
            new OAEPParameterSpec("SHA-256","MGF1",MGF1ParameterSpec.SHA256,PSource.PSpecified.DEFAULT));
        byte[] secret=wrap.doFinal(decode(compact[1]));
        try {
            check(secret.length==32);
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(secret,"AES"),new GCMParameterSpec(128,iv));
            cipher.updateAAD(compact[0].getBytes(StandardCharsets.US_ASCII));
            byte[] combined = Arrays.copyOf(data,data.length+tag.length);
            System.arraycopy(tag,0,combined,data.length,tag.length);
            byte[] clear = cipher.doFinal(combined);
            try { return new JSONObject(new String(clear,StandardCharsets.UTF_8)); }
            finally { Arrays.fill(clear,(byte)0); }
        } finally {
            Arrays.fill(secret,(byte)0);
        }
    }
}
