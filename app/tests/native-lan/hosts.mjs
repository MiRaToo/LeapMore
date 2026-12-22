// Test-only host boundaries. No fixture sends a packet to a network interface.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import ts from 'typescript';

const source = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const native = name => fileURLToPath(new URL('../../native/' + name, import.meta.url));

function child(command, args) {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const exited = once(child, 'exit');
  const send = object => child.stdin.write(JSON.stringify(object) + '\n');
  return {
    async run(input, respond) {
      send(input);
      for (;;) {
        const line = await lines.next();
        assert(!line.done, 'native fixture exited early');
        const event = JSON.parse(line.value);
        if (!event.post) return event;
        send(await respond(event.post));
      }
    },
    async close() {
      child.stdin.end();
      const [code, signal] = await exited;
      assert.equal(code, 0, String(signal));
    },
  };
}

export function ios(dir, phone = false) {
  // Production iOS uses a redirect-denying delegate. The fixture's URLProtocol
  // never forwards a request outside this process.
  assert.match(source('../../native/ios/DirectQuickRuntime.swift'),
    /willPerformHTTPRedirection[^{}]+\{\s*completionHandler\(nil\)\s*\}/);
  execFileSync('swiftc', ['-module-cache-path', dir + '/cache', native('ios/BackendTransport.swift'),
    ...(phone ? ['-D', 'PHONE_FIXTURE', native('ios/VehicleKeyGrant.swift'), native('ios/PairedVehicleGrant.swift'),
      native('ios/PairedVehicleEnvelope.swift'), fileURLToPath(new URL('PhoneFixture.swift', import.meta.url))] : []),
    fileURLToPath(new URL('main.swift', import.meta.url)), '-o', dir + '/ios'], { stdio: 'inherit' });
  return child(dir + '/ios', []);
}

export function android(dir) {
  const studio = process.env.DEVECO_CONTENTS ?? '/Applications/DevEco-Studio.app/Contents';
  const jdk = process.env.JAVA_HOME ?? studio + '/jbr/Contents/Home';
  const lib = studio + '/plugins/deveco-code-plugin/lib/';
  const jars = process.env.LEAPMORE_LAN_CLASSPATH ?? [
    lib + 'okhttp-jvm-5.1.0.jar', lib + 'okio-jvm-3.16.0.jar', lib + 'json-20250107.jar',
    studio + '/plugins/codescanner/lib/kotlin-stdlib-2.3.10.jar',
  ].join(':');
  const original = source('../../native/android/BackendTransport.java');
  const builder = 'new OkHttpClient.Builder()';
  assert.equal(original.split(builder).length, 2);
  assert.equal(original.match(/\.newCall\(/g)?.length, 1);
  for (const setting of ['.cookieJar(CookieJar.NO_COOKIES)', '.authenticator(Authenticator.NONE)', '.proxy(Proxy.NO_PROXY)',
    '.followRedirects(false)', '.followSslRedirects(false)', '.retryOnConnectionFailure(false)']) assert(original.includes(setting));
  // Install only an in-memory interceptor in a temporary source copy.
  const files = {
    BackendTransport: original.replace(builder, builder + '.addInterceptor(Fixture::post)'),
    PairedKeyGrant: source('../../native/android/PairedKeyGrant.java'),
    PairedEnvelope: source('../../native/android/PairedEnvelope.java'),
    PhoneFixture: source('PhoneFixture.java'),
    Context: 'package android.content; public class Context {}',
    SystemClock: 'package android.os; public class SystemClock {public static long elapsedRealtime(){return System.nanoTime()/1000000;}}',
    Base64: 'package android.util; public class Base64 {public static final int NO_WRAP=2, URL_SAFE=8, NO_PADDING=1;' +
      'public static String encodeToString(byte[] data,int f){var c=(f&8)>0?java.util.Base64.getUrlEncoder():java.util.Base64.getEncoder();' +
      'return ((f&1)>0?c.withoutPadding():c).encodeToString(data);}' +
      'public static byte[] decode(String s,int f){return ((f&8)>0?java.util.Base64.getUrlDecoder():java.util.Base64.getDecoder()).decode(s);}}',
    Fixture: source('Fixture.java'),
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(dir + '/' + name + '.java', text);
  execFileSync(jdk + '/bin/javac', ['-proc:none', '-cp', jars, '-d', dir, ...Object.keys(files).map(n => dir + '/' + n + '.java')],
    { stdio: 'inherit' });
  return child(jdk + '/bin/java', ['-cp', dir + ':' + jars, 'com.leapmore.app.Fixture']);
}

// Exercise the widget source with an in-memory RCP and the documented ArkTS
// GcmParamsSpec convention: the decryptor takes the GCM tag separately.
export function harmony() {
  const sourceCode = source('../../native/harmony/WidgetBackend.ets');
  const js = ts.transpileModule(sourceCode, { compilerOptions: { module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  let respond, mockHTTPS;
  const util = {
    TextEncoder: class { encodeInto(value) { return Buffer.from(value); } },
    TextDecoder: { create: () => ({ decodeToString: value => Buffer.from(value).toString() }) },
    Base64Helper: class {
      encodeToStringSync(value) { return Buffer.from(value).toString('base64'); }
      decodeSync(value) { return Buffer.from(value, 'base64'); }
    },
  };
  const rcp = {
    Request: class { constructor(url, method, headers, body) { Object.assign(this, { url, method, headers, body }); } },
    createSession(config) {
      assert.equal(config.cookies, undefined);
      assert.equal(config.cookieRepository, undefined);
      assert.equal(config.requestConfiguration.transfer.autoRedirect, false);
      return { close() {}, async fetch(request) {
        if (request.url.startsWith('http://')) assert.equal(config.requestConfiguration.proxy, 'no-proxy');
        else assert.ok(mockHTTPS && request.url.startsWith(mockHTTPS + '/api/'));
        const { status, body } = await respond(request);
        return { statusCode: status, body: Uint8Array.from(Buffer.from(body)).buffer };
      } };
    },
  };
  const cryptoFramework = {
    CryptoMode: { ENCRYPT_MODE: 1, DECRYPT_MODE: 2 },
    createRandom: () => ({ generateRandomSync: n => ({ data: randomBytes(n) }) }),
    createSymKeyGenerator(algorithm) {
      assert.equal(algorithm, 'AES256');
      return { convertKey: ({ data }) => data };
    },
    createCipher(algorithm) {
      assert.equal(algorithm, 'AES256|GCM|NoPadding');
      let cipher, encrypt;
      return {
        init(mode, key, spec) {
          assert.equal(spec.algName, 'GcmParamsSpec');
          encrypt = mode === 1;
          cipher = (encrypt ? createCipheriv : createDecipheriv)('aes-256-gcm', key, spec.iv.data);
          cipher.setAAD(spec.aad.data);
          if (!encrypt) cipher.setAuthTag(spec.authTag.data);
        },
        doFinal({ data }) {
          const pieces = [cipher.update(data), cipher.final()];
          if (encrypt) pieces.push(cipher.getAuthTag());
          return { data: Buffer.concat(pieces) };
        },
      };
    },
  };
  const modules = {
    '@kit.ArkTS': { util, url: { URL: { parseURL: value => new URL(value) } } },
    '@kit.RemoteCommunicationKit': { rcp }, '@kit.CryptoArchitectureKit': { cryptoFramework },
  };
  new Function('exports', 'require', js)(exports, name => modules[name]);
  return {
    async run(input, reply) {
      respond = reply;
      mockHTTPS = input.mockHTTPS ? input.connection.url : undefined;
      let reads = 0;
      const vault = { get(key) { assert.equal(key, 'ha-credential'); reads++; return input.haCredential ?? null; } };
      const output = await exports.sendBackend(JSON.stringify(input.request), input.target,
        JSON.stringify(input.connection), vault, Date.now() + 10000, async () => true);
      return { output, reads };
    },
    async close() {},
  };
}
