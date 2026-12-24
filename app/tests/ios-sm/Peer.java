import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.Security;
import java.util.Arrays;
import java.util.Base64;
import java.util.HexFormat;
import javax.crypto.Cipher;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.bouncycastle.asn1.gm.GMNamedCurves;
import org.bouncycastle.crypto.agreement.SM2KeyExchange;
import org.bouncycastle.crypto.params.*;
import org.bouncycastle.jce.provider.BouncyCastleProvider;

// Independent responder for the same synthetic vehicle as Android's VehicleKeySmTest.
public class Peer {
    public static void main(String[] args) throws Exception {
        Security.addProvider(new BouncyCastleProvider());
        var auth = Base64.getDecoder().decode(args[0]);
        var domain = new ECDomainParameters(GMNamedCurves.getByName("sm2p256v1"));
        var local = new ECPrivateKeyParameters(BigInteger.valueOf(7), domain);
        var phone = new ECPublicKeyParameters(domain.getCurve().decodePoint(Arrays.copyOfRange(auth, 8, 73)), domain);
        var id = "1234567812345678".getBytes(StandardCharsets.US_ASCII);
        var responder = new SM2KeyExchange();
        responder.init(new ParametersWithID(new SM2KeyExchangePrivateParameters(false, local, local), id));
        var shared = responder.calculateKey(256, new ParametersWithID(new SM2KeyExchangePublicParameters(phone, phone), id));
        var digest = MessageDigest.getInstance("SM3", "BC");
        digest.update(auth, 4, 4);
        var selector = digest.digest(new StringBuilder("TEST0000000000000").reverse().toString().getBytes(StandardCharsets.US_ASCII));
        digest.update(String.format(java.util.Locale.ROOT, "%05d", (selector[0] & 255) >> 4).getBytes(StandardCharsets.US_ASCII));
        var hex = HexFormat.of().formatHex(digest.digest(shared));
        var key = new SecretKeySpec(hex.substring(0, 16).getBytes(StandardCharsets.US_ASCII), "SM4");
        var iv = new IvParameterSpec(hex.substring(48).getBytes(StandardCharsets.US_ASCII));
        var cipher = Cipher.getInstance("SM4/CBC/PKCS7Padding", "BC");
        cipher.init(Cipher.DECRYPT_MODE, key, iv);
        var text = switch (args[3]) {
            case "8" -> "77;a;driver;phone;b;c;d;tail;72;2.05;05;20;0;0;";
            case "9" -> "77;a;driver;phone;b;c;d;tail;72;2.05;05;20;1;0;0;1;";
            default -> "77;a;driver;phone;b;c;d;69;1.00;04;21;1;0;0;0;";
        };
        var textBytes = text.getBytes(StandardCharsets.US_ASCII);
        var expected = ByteBuffer.allocate(textBytes.length + 7).order(ByteOrder.LITTLE_ENDIAN)
            .putInt(textBytes.length).put(textBytes).put(new byte[]{1,2,3}).array();
        var actual = cipher.doFinal(Base64.getDecoder().decode(Arrays.copyOfRange(auth, 73, auth.length - 2)));
        if (!Arrays.equals(actual, expected)) throw new AssertionError("Incorrect authentication");
        var config = Base64.getDecoder().decode(args[1]);
        var settings = cipher.doFinal(Base64.getDecoder().decode(Arrays.copyOfRange(config, 6, config.length)));
        if (settings.length != ("8".equals(args[3]) ? 17 : 19) || settings[9] != 3 || settings[13] != 7)
            throw new AssertionError("Incorrect zone");
        if (!args[3].equals("legacy") && (settings[10] != 72 || (settings[11] & 255) != 205 || settings[14] != 20))
            throw new AssertionError("Incorrect calibration");
        var reconnect = Base64.getDecoder().decode(args[2]);
        var header = ByteBuffer.wrap(reconnect).order(ByteOrder.LITTLE_ENDIAN);
        if (header.get() != (byte)0xaa || header.get() != (byte)0xee || header.getShort() != reconnect.length - 4)
            throw new AssertionError("Incorrect reconnect header");
        var tag = digest.digest(Arrays.copyOf(reconnect, reconnect.length - 16));
        if (!Arrays.equals(Arrays.copyOf(tag, 16), Arrays.copyOfRange(reconnect, reconnect.length - 16, reconnect.length)))
            throw new AssertionError("Incorrect reconnect tag");
        var body = cipher.doFinal(Base64.getDecoder().decode(Arrays.copyOfRange(reconnect, 73, reconnect.length - 18)));
        var expectedBody = ByteBuffer.allocate(29).order(ByteOrder.LITTLE_ENDIAN)
            .putLong(79).put(new byte[]{1, 2, 3, 4, 69, 100, 0, 4, 21, 1, 0, 0, 0})
            .putShort((short)6).put("driver".getBytes(StandardCharsets.US_ASCII)).array();
        if (!Arrays.equals(body, expectedBody)) throw new AssertionError("Incorrect reconnect fields");
        cipher.init(Cipher.ENCRYPT_MODE, key, iv);
        for (String reply : new String[]{"0;fixture;", "2;3;0", "0;2;2.0.0", "1;01020304", "2;00;3"}) {
            var payload = Base64.getEncoder().encode(cipher.doFinal(reply.getBytes(StandardCharsets.US_ASCII)));
            System.out.write(ByteBuffer.allocate(6).order(ByteOrder.LITTLE_ENDIAN)
                .put((byte)0xaa).put((byte)0xab).putInt(payload.length).array());
            System.out.write(payload);
        }
        System.out.flush();
    }
}
