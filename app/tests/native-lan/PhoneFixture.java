package com.leapmore.app;

import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;
import java.util.UUID;
import org.json.JSONObject;

import static com.leapmore.app.PairedKeyGrant.check;

/** Synthetic KeyStore and car boundary. Uses the shipping JCA envelope, profile and LAN sender.
 *  Deliberately accepts only test VINs, a fixed mock issuer, and intercepted requests. */
final class PhoneFixture {
    static KeyPair signing;
    static String registration;
    static PairedKeyGrant.Pending pending;
    static PairedKeyGrant.Lease saved;

    static JSONObject dispatch(JSONObject row) throws Exception {
        String method = row.getString("phone");
        if (method.equals("simulateLostRecord")) {
            check(saved != null);
            saved = null;
            return new JSONObject().put("empty", true);
        }
        if (method.equals("registration")) {
            if (signing == null) {
                var ec = KeyPairGenerator.getInstance("EC");
                ec.initialize(new ECGenParameterSpec("secp256r1"));
                signing = ec.generateKeyPair();
                registration = Base64.getEncoder().encodeToString(signing.getPublic().getEncoded());
            }
            return new JSONObject().put("publicKey",registration);
        }
        var connection = row.getJSONObject("connection");
        LeapVaultPlugin.session = connection.toString();
        var args = row.getJSONObject("options");
        var car = connection.getJSONArray("vehicles").getJSONObject(0);
        String vin = car.getString("vin");
        check(signing != null && vin.matches("TEST[0-9]{13}"));
        long now = System.currentTimeMillis();
        String scope = connection.getString("accountScope");
        var pair = PairedKeyGrant.paired(connection,scope,car.getString("id"),vin,now);
        for (String family : new String[]{"C01","C10","C11","C16","T03","B10","A10","S01","unknown",""}) {
            var input = new JSONObject(connection.toString());
            var selected = input.getJSONArray("vehicles").getJSONObject(0);
            selected.put("carType",family).put("model",family);
            var candidate = PairedKeyGrant.paired(input,scope,car.getString("id"),vin,now);
            check(candidate.modernCar() == (family.equals("C10") || family.equals("C16")));
        }
        String phone = PairedKeyGrant.digest(signing.getPublic().getEncoded()).substring(0,32);
        // Foreground refresh must preserve the grant. A changed token or
        // vehicle permission must not silently keep the background service.
        check(pair.sameGrant(new JSONObject(connection.toString()),now));
        check(!pair.sameGrant(new JSONObject(connection.toString()).put("token","different-simulated-device-token"),now));
        var narrowed = new JSONObject(connection.toString());
        narrowed.getJSONArray("vehicles").getJSONObject(0).getJSONObject("grants").put("control",false);
        check(!pair.sameGrant(narrowed,now));
        if (method.equals("review")) {
            check(saved != null);
            var status = BackendTransport.phoneRequest(null,scope,pair.ref(),vin,false,
                new JSONObject().put("vehicle_ref",pair.ref()));
            check(!saved.revoked(status) && !saved.due(status,now));
            // Model a lease that reaches its refresh window without sleeping or changing clocks.
            var previous = new PairedKeyGrant.Lease(scope,pair.ref(),pair.binding(),phone,saved.grantId(),
                now - 18 * 3600_000L, now + 3600_000L);
            check(previous.due(status,now) && !previous.due(status,previous.validUntil()));
            check(!previous.active(pair,"other-phone",now));
            pending = new PairedKeyGrant.Pending(pair, UUID.randomUUID().toString(),"continue",
                UUID.randomUUID().toString(),now);
            var response = BackendTransport.phoneContinuation(null,pending,previous.grantId());
            args.put("validUntil",previous.renewalLimit(pending,response,System.currentTimeMillis()))
                .put("purpose","continue").put("sessionId",pending.operation()).put("requestId",pending.request())
                .put("receiptId",response.getString("receipt_id")).put("grantId",previous.grantId());
        } else {
            check(scope.equals(args.opt("scope")) && vin.equals(args.opt("vin")) && pair.ref().equals(args.opt("vehicleId")));
            if (method.equals("beginAuthorization")) {
                pending = new PairedKeyGrant.Pending(pair,args.getString("sessionId"),args.getString("purpose"),
                    UUID.randomUUID().toString(),now);
                pending.validate(now);
                return new JSONObject().put("requestId",pending.request()).put("sessionId",pending.operation())
                    .put("purpose",pending.purpose());
            }
            check(method.equals("finishAuthorization"));
        }
        check(pending != null && pending.pair().equals(pair) && pending.request().equals(args.opt("requestId"))
            && pending.operation().equals(args.opt("sessionId")) && pending.purpose().equals(args.opt("purpose")));
        String receipt = args.getString("receiptId"), grant = args.getString("grantId");
        boolean first = pending.purpose().equals("enroll");
        check(!first || saved == null);
        long deadline = args.getLong("validUntil");
        var envelope = new PairedEnvelope();
        String original = first ? "-" : pair.previous(receipt,registration,"simulation");
        var proof = envelope.proof(pending,receipt,grant,original,signing.getPrivate());
        JSONObject sealed;
        if (Boolean.TRUE.equals(connection.opt("lan"))) {
            sealed = BackendTransport.phoneRequest(null,scope,pair.ref(),vin,true,proof);
        } else {
            // The Node harness binds this to a private, temporary Runtime over stdin only.
            check("server".equals(connection.opt("kind")) && "https://studio.invalid".equals(connection.opt("url")));
            System.out.println(new JSONObject().put("post",new JSONObject().put("operation","bluetooth/complete").put("params",proof)));
            sealed = new JSONObject(Fixture.input.readLine());
        }
        var data = envelope.open(sealed);
        if (first) check("not-a-vehicle-key".equals(data.getJSONObject("activation").opt("fixture")));
        else check(!data.has("activation"));
        var lease = pending.accept(data,receipt,grant,deadline,registration,phone,"simulation",System.currentTimeMillis());
        check(lease.active(pair,phone,now) && !lease.active(pair,phone,deadline));
        saved = PairedKeyGrant.Lease.decode(new JSONObject(lease.encode().toString()));
        check(lease.equals(saved));
        if (pair.shareUntil() == 0) {
            check(saved.validUntil() == PairedKeyGrant.NO_EXPIRY);
            check(saved.active(pair,phone,now + 30L*86_400_000L));
        }
        // A consumed reply cannot be used twice or with a different account.
        try { envelope.open(sealed); throw new AssertionError(); }
        catch (java.security.GeneralSecurityException expected) { }
        try {
            pending.accept(data,receipt,grant,deadline,registration,phone,"different",System.currentTimeMillis());
            throw new AssertionError();
        } catch (java.security.GeneralSecurityException expected) { }
        pending = null;
        return new JSONObject().put("grantId",grant).put("validUntil",deadline).put("renewed",!first);
    }
}
