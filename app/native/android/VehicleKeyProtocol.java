package com.leapmore.app;

import android.util.Base64;
import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.AlgorithmParameters;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import java.util.Locale;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class VehicleKeyProtocol implements AutoCloseable {
    static final int ECC = 0;
    static final int SM = 1;
    enum Zone {
        DEFAULT("default"), NEAR("near"), FAR("far");

        final String value;
        Zone(String value) { this.value = value; }

        static Zone parse(String value) {
            for (Zone zone : values()) if (zone.value.equals(value)) return zone;
            return null;
        }

        int distance(boolean modernCar) {
            return switch (this) {
                case NEAR -> 4;
                case FAR -> 7;
                case DEFAULT -> modernCar ? 4 : 8;
            };
        }
    }
    private static final int MAX_FRAME = 65539;
    private static final byte START = (byte) 0xaa;
    private final int identifier = new SecureRandom().nextInt();
    private final byte[] publicKey = new byte[65];
    private final byte[] key;
    private final byte[] iv;
    private final int keyType;
    private boolean closed;

    VehicleKeyProtocol(String vin, String peerKey, String passwordCard) throws GeneralSecurityException {
        this(vin, peerKey, passwordCard, ECC);
    }

    VehicleKeyProtocol(String vin, String peerKey, String passwordCard, int keyType) throws GeneralSecurityException {
        if (!supports(keyType) || !passwordCard.matches("[\\x20-\\x7E]{80,4096}")) {
            throw new GeneralSecurityException("Invalid certificate");
        }
        this.keyType = keyType;
        byte[] shared;
        if (keyType == SM) {
            var sm = VehicleKeySm.newExchange(peerKey, new SecureRandom());
            System.arraycopy(sm.publicPoint(), 0, publicKey, 0, publicKey.length);
            shared = sm.shared();
        } else {
            shared = agreeEcc(peerKey);
        }
        byte[] selector = digest(buffer(4).putInt(identifier).array(),
            new StringBuilder(vin).reverse().toString().getBytes(StandardCharsets.US_ASCII));
        int cardOffset = ((selector[0] & 255) >>> 4) * 5;
        byte[] card = passwordCard.substring(cardOffset, cardOffset + 5).getBytes(StandardCharsets.US_ASCII);
        byte[] hash = null;
        try {
            hash = digest(card, shared);
            key = hexBytes(hash, 0);
            iv = hexBytes(hash, 24);
        } finally {
            Arrays.fill(shared, (byte) 0);
            Arrays.fill(selector, (byte) 0);
            Arrays.fill(card, (byte) 0);
            if (hash != null) Arrays.fill(hash, (byte) 0);
        }
    }

    static boolean supports(int keyType) {
        return keyType == ECC || keyType == SM;
    }

    private byte[] agreeEcc(String peerKey) throws GeneralSecurityException {
        if (peerKey.length() > 128) throw new GeneralSecurityException("Invalid certificate");
        byte[] peer = Base64.decode(peerKey, Base64.DEFAULT);
        if (peer.length != 65 || peer[0] != 4) {
            throw new GeneralSecurityException("Invalid certificate");
        }
        var curve = new ECGenParameterSpec("secp256r1");
        var parameters = AlgorithmParameters.getInstance("EC");
        parameters.init(curve);
        var x = new BigInteger(1, Arrays.copyOfRange(peer, 1, 33));
        var y = new BigInteger(1, Arrays.copyOfRange(peer, 33, 65));
        var factory = KeyFactory.getInstance("EC");
        var remote = factory.generatePublic(new ECPublicKeySpec(new ECPoint(x, y), parameters.getParameterSpec(ECParameterSpec.class)));
        var generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(curve);
        var local = generator.generateKeyPair();
        ECPoint point = ((ECPublicKey) local.getPublic()).getW();
        publicKey[0] = 4;
        coordinate(point.getAffineX(), 1);
        coordinate(point.getAffineY(), 33);
        var agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(local.getPrivate());
        agreement.doPhase(remote, true);
        return agreement.generateSecret();
    }

    private byte[] digest(byte[]... parts) throws GeneralSecurityException {
        if (keyType == SM) return VehicleKeySm.digest(parts);
        var digest = MessageDigest.getInstance("SHA-256");
        for (byte[] part : parts) digest.update(part);
        return digest.digest();
    }

    private void coordinate(BigInteger value, int offset) {
        byte[] bytes = value.toByteArray();
        int length = Math.min(bytes.length, 32);
        System.arraycopy(bytes, bytes.length - length, publicKey, offset + 32 - length, length);
    }

    private static byte[] hexBytes(byte[] hash, int offset) {
        byte[] alphabet = "0123456789abcdef".getBytes(StandardCharsets.US_ASCII);
        byte[] bytes = new byte[16];
        for (int i = 0; i < 8; i++) {
            int value = hash[offset + i] & 255;
            bytes[2 * i] = alphabet[value >>> 4];
            bytes[2 * i + 1] = alphabet[value & 15];
        }
        return bytes;
    }

    byte[] authenticate(String template, String signature, String account, String device, boolean modernCar, long seconds)
            throws GeneralSecurityException {
        return authenticate(template, signature, account, device, modernCar, false, false, seconds);
    }

    byte[] authenticate(String template, String signature, String account, String device, boolean modernCar,
                        boolean passiveUnlock, boolean passiveLock, long seconds) throws GeneralSecurityException {
        return authenticate(template, signature, account, device, modernCar, passiveUnlock, passiveLock, Zone.DEFAULT, seconds);
    }

    byte[] authenticate(String template, String signature, String account, String device, boolean modernCar,
                        boolean passiveUnlock, boolean passiveLock, Zone zone, long seconds) throws GeneralSecurityException {
        return authenticate(template, signature, account, device, modernCar, passiveUnlock, passiveLock, zone, seconds, Profile.DEFAULT);
    }

    byte[] authenticate(String template, String signature, String account, String device, boolean modernCar,
                        boolean passiveUnlock, boolean passiveLock, Zone zone, long seconds, Profile profile)
            throws GeneralSecurityException {
        if (template.length() > 4096 || signature.length() > 4096) throw new GeneralSecurityException("Certificate too large");
        String[] fields = template.split(";", -1);
        if (fields.length < 6 || account.isEmpty() || device.isEmpty() || account.contains(";") || device.contains(";")) {
            throw new GeneralSecurityException("Invalid certificate identity");
        }
        fields[1] = account;
        fields[2] = device;
        // Keep the original wire format for previously issued credentials.
        String identity = String.join(";", profile.minor() == null ? Arrays.copyOf(fields, 6) : fields);
        String settings = Integer.valueOf(8).equals(profile.minor())
            ? flag(passiveUnlock) + ";" + flag(passiveLock)
            : "1;" + flag(passiveLock) + ";" + flag(passiveUnlock) + ";" + flag(profile.button());
        String text = seconds + ";" + identity + ";" + profile.resolve(modernCar, zone).text() + ";" + settings + ";";
        byte[] body = text.getBytes(StandardCharsets.UTF_8);
        byte[] proof = Base64.decode(signature, Base64.DEFAULT);
        if (proof.length == 0) throw new GeneralSecurityException("Missing certificate proof");
        byte[] plain = buffer(4 + body.length + proof.length).putInt(body.length).put(body).put(proof).array();
        byte[] encrypted = encrypt(plain);
        Arrays.fill(body, (byte) 0);
        Arrays.fill(proof, (byte) 0);
        int size = 4 + publicKey.length + encrypted.length + 2;
        if (size > 65535) throw new GeneralSecurityException("Certificate too large");
        return buffer(4 + size).put(START).put((byte) 0xae).putShort((short) size)
            .putInt(identifier).put(publicKey).put(encrypted).put((byte) 1).put((byte) 9).array();
    }

    byte[] command(boolean lock, long seconds) throws GeneralSecurityException {
        byte[] body = buffer(9).putLong(seconds).put((byte) (lock ? 2 : 1)).array();
        return businessFrame(body);
    }

    record Profile(Integer minor, String calibration, boolean legacy) {
        static final Profile DEFAULT = new Profile(null, null);

        Profile(Integer minor, String calibration) { this(minor, calibration, false); }
        Profile {
            if (minor != null && minor != 8 && minor != 9) minor = null;
            if (Calibration.parse(calibration) == null) calibration = null;
        }
        Profile preservingFormat() { return minor == null ? new Profile(null, calibration, true) : this; }
        boolean button() { return Integer.valueOf(9).equals(minor); }

        Calibration resolve(boolean modern, Zone zone) {
            Calibration source = Calibration.parse(calibration);
            int distance = zone.distance(modern);
            if (source != null) {
                if (zone == Zone.DEFAULT) return source;
                if (source.lock() - distance >= 4) return new Calibration(source.power(), source.scale(), distance, source.lock());
            }
            return modern ? new Calibration(69, 100, distance, 21) : new Calibration(56, 200, distance, 16);
        }
    }

    record Calibration(int power, int scale, int distance, int lock) {
        static Calibration parse(String value) {
            if (value == null || !value.matches("[0-9]{1,3};[0-9]{1,3}\\.[0-9]{2};[0-9]{1,3};[0-9]{1,3}")) return null;
            String[] fields = value.split(";");
            int power = Integer.parseInt(fields[0]), scale = Integer.parseInt(fields[1].replace(".", ""));
            int distance = Integer.parseInt(fields[2]), lock = Integer.parseInt(fields[3]);
            if (power < 1 || power > 255 || scale < 1 || scale > 65535 || distance < 1 ||
                    distance > 255 || lock > 255 || lock - distance < 4) return null;
            return new Calibration(power, scale, distance, lock);
        }

        String text() {
            return String.format(Locale.ROOT, "%d;%d.%02d;%02d;%d", power, scale / 100, scale % 100, distance, lock);
        }

        void put(ByteBuffer target) {
            target.put((byte) power).putShort((short) scale).put((byte) distance).put((byte) lock);
        }
    }

    byte[] configuration(boolean unlock, boolean lock, boolean modernCar, int minor, long seconds)
            throws GeneralSecurityException {
        return configuration(unlock, lock, modernCar, minor, Zone.DEFAULT, seconds);
    }

    byte[] configuration(boolean unlock, boolean lock, boolean modernCar, int minor, Zone zone, long seconds)
            throws GeneralSecurityException {
        return configuration(unlock, lock, modernCar, minor, zone, seconds, Profile.DEFAULT);
    }

    byte[] configuration(boolean unlock, boolean lock, boolean modernCar, int minor, Zone zone, long seconds, Profile profile)
            throws GeneralSecurityException {
        return businessFrame(configurationBody(unlock, lock, modernCar, minor, zone, seconds, profile));
    }

    static byte[] configurationBody(boolean unlock, boolean lock, boolean modernCar, int minor, long seconds) {
        return configurationBody(unlock, lock, modernCar, minor, Zone.DEFAULT, seconds);
    }

    static byte[] configurationBody(boolean unlock, boolean lock, boolean modernCar, int minor, Zone zone, long seconds) {
        return configurationBody(unlock, lock, modernCar, minor, zone, seconds, Profile.DEFAULT);
    }

    static byte[] configurationBody(boolean unlock, boolean lock, boolean modernCar, int minor, Zone zone, long seconds, Profile profile) {
        ByteBuffer body = buffer(minor < 9 ? 16 : 18).putLong(seconds).put((byte) 3);
        profile.resolve(modernCar, zone).put(body);
        if (minor < 9) body.put(flag(unlock)).put(flag(lock));
        else body.put(flag(profile.button() || unlock || lock)).put(flag(lock)).put(flag(unlock)).put(flag(profile.button()));
        return body.array();
    }

    private static byte flag(boolean value) { return (byte) (value ? 1 : 0); }

    static boolean acceptsAuthentication(String response) {
        // Pre-version replies had an opaque nonempty lock status. A third field
        // is accepted only for a known status followed by a numeric version.
        return response.getBytes(StandardCharsets.UTF_8).length <= 1027 &&
            (response.matches("0;[^;\\x00-\\x1f\\x7f]+;?") ||
                response.matches("0;[012];[0-9]{1,3}(?:\\.[0-9]{1,3}){2};?"));
    }

    static Boolean lockState(String response) {
        if (response.startsWith("0;1;") || response.equals("0;1")) return false;
        if (response.startsWith("0;2;") || response.equals("0;2")) return true;
        return null;
    }

    static boolean acceptsConfiguration(String response) {
        return response.matches("2;(?:3;00?|00?;3);?");
    }

    static boolean isConfigurationReply(String response) {
        return response.matches("2;(?:3;[0-9]{1,3}|[0-9]{1,3};3);?");
    }

    static String reconnectToken(String value) {
        return value != null && value.length() <= 1024 && (value.length() & 1) == 0 &&
            value.matches("[a-fA-F0-9]+") ? value : null;
    }

    static String receivedToken(String response) {
        if (!response.startsWith("1;") || response.length() < 4) return null;
        return reconnectToken(response.substring(2, response.endsWith(";") ? response.length() - 1 : response.length()));
    }

    // A reconnect credential is only a shorter, vehicle-issued proof. Every
    // connection still negotiates a fresh session and requires the normal ACK.
    byte[] reconnect(String token, String account, boolean modern, boolean unlock, boolean lock,
                     Zone zone, long seconds, Profile profile) throws GeneralSecurityException {
        if (reconnectToken(token) == null || account.isEmpty() || account.contains(";") || account.length() > 4096)
            throw new GeneralSecurityException("Invalid reconnect material");
        byte[] identity = account.getBytes(StandardCharsets.UTF_8);
        ByteBuffer body = buffer(8 + token.length() / 2 + 9 + 2 + identity.length);
        try {
            body.putLong(seconds);
            for (int i = 0; i < token.length(); i += 2) {
                body.put((byte) ((Character.digit(token.charAt(i), 16) << 4) | Character.digit(token.charAt(i + 1), 16)));
            }
            profile.resolve(modern, zone).put(body);
            body.put((byte) 1).put(flag(lock)).put(flag(unlock)).put(flag(profile.button()));
            body.putShort((short) identity.length).put(identity);
            byte[] encrypted = encrypt(body.array());
            int size = 4 + publicKey.length + encrypted.length + 2 + 16;
            byte[] header = buffer(4 + size - 16).put(START).put((byte) 0xee).putShort((short) size)
                .putInt(identifier).put(publicKey).put(encrypted).put((byte) 1).put((byte) 9).array();
            byte[] checksum = digest(header);
            try { return buffer(4 + size).put(header).put(checksum, 0, 16).array(); }
            finally { Arrays.fill(checksum, (byte) 0); }
        } finally {
            Arrays.fill(identity, (byte) 0);
            Arrays.fill(body.array(), (byte) 0);
        }
    }

    enum Recovery { NONE, FULL, RETRY }

    /** Only authentication is retryable. No command, configuration or user action is reissued. */
    static final class RecoveryPolicy {
        private boolean fallbackUsed, retryUsed;
        Recovery rejected(boolean reconnect, int code) {
            if (reconnect && !fallbackUsed && (code == 3 || code == 4 || code == 7)) {
                fallbackUsed = true;
                return Recovery.FULL;
            }
            if (code == 17 && !retryUsed) {
                retryUsed = true;
                return Recovery.RETRY;
            }
            return Recovery.NONE;
        }
    }

    private byte[] businessFrame(byte[] body) throws GeneralSecurityException {
        byte[] encrypted = encrypt(buffer(body.length + 1).put(crc(body)).put(body).array());
        return buffer(6 + encrypted.length).put(START).put((byte) 0xab).putInt(encrypted.length).put(encrypted).array();
    }

    private byte[] encrypt(byte[] plain) throws GeneralSecurityException {
        try { return Base64.encode(crypt(true, plain), Base64.NO_WRAP); }
        finally { Arrays.fill(plain, (byte) 0); }
    }

    String response(byte[] payload) throws GeneralSecurityException {
        byte[] plain = crypt(false, Base64.decode(payload, Base64.DEFAULT));
        try { return new String(plain, StandardCharsets.UTF_8); }
        finally { Arrays.fill(plain, (byte) 0); }
    }

    private byte[] crypt(boolean encrypt, byte[] input) throws GeneralSecurityException {
        if (closed) throw new GeneralSecurityException("Closed session");
        if (keyType == SM) return VehicleKeySm.crypt(encrypt, input, key, iv);
        Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
        cipher.init(encrypt ? Cipher.ENCRYPT_MODE : Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new IvParameterSpec(iv));
        return cipher.doFinal(input);
    }

    @Override public void close() {
        closed = true;
        Arrays.fill(key, (byte) 0);
        Arrays.fill(iv, (byte) 0);
    }

    private static ByteBuffer buffer(int capacity) {
        return ByteBuffer.allocate(capacity).order(ByteOrder.LITTLE_ENDIAN);
    }

    static byte crc(byte[] bytes) {
        int result = 0;
        for (byte next : bytes) {
            result ^= next & 255;
            for (int bit = 0; bit < 8; bit++) {
                result = ((result << 1) ^ ((result & 0x80) == 0 ? 0 : 0x07)) & 255;
            }
        }
        return (byte) result;
    }

    record Frame(int event, byte[] payload, boolean startedBeforeRequest) {
        int rejectionCode() {
            return !startedBeforeRequest && event == 1 && payload.length > 0 ? payload[payload.length - 1] & 255 : -1;
        }
        boolean confirms(boolean lock) {
            return !startedBeforeRequest && event == 2 && payload.length >= 3 && payload[1] == 1 && payload[2] == (lock ? 2 : 1);
        }
    }

    interface Receiver { void receive(Frame frame) throws GeneralSecurityException; }

    static final class Decoder {
        private final ByteBuffer pending = buffer(MAX_FRAME + 512);
        private int preexisting;

        // A reply may span multiple notifications. Preserve the partial frame
        // but do not let its tail acknowledge a later request.
        void beginRequest() { preexisting = pending.position(); }

        void append(byte[] bytes, Receiver receiver) throws GeneralSecurityException {
            if (bytes.length > 512 || bytes.length > pending.remaining()) throw new GeneralSecurityException("Invalid frame length");
            pending.put(bytes).flip();
            while (pending.remaining() >= 2) {
                int start = pending.position();
                int type = pending.get(start + 1) & 255;
                if (pending.get(start) != START || (type != 0xab && type != 0xac)) {
                    pending.position(start + 1);
                    continue;
                }
                int header = type == 0xab ? 6 : 10;
                if (pending.remaining() < header) break;
                int size = pending.getInt(start + header - 4);
                if (size <= 0 || size > MAX_FRAME - header) {
                    pending.position(start + 1);
                    continue;
                }
                if (pending.remaining() < header + size) break;
                int event = type == 0xab ? -1 : pending.get(start + 5) & 255;
                byte[] payload = new byte[size];
                pending.position(start + header);
                pending.get(payload);
                receiver.receive(new Frame(event, payload, start < preexisting));
            }
            preexisting = Math.max(0, preexisting - pending.position());
            pending.compact();
        }
    }
}
