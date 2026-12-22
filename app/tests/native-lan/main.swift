// Local executable for check.mjs. The host has no Keychain or network access.
import Foundation

typealias Object = [String: Any]
func parse(_ text: String) -> Object {
    try! JSONSerialization.jsonObject(with: Data(text.utf8)) as! Object
}
func send(_ obj: Object) {
    print(DirectQuickRuntime.json(obj))
    fflush(stdout)
}
enum DirectQuickRuntime {
    static func json(_ obj: Any) -> String {
        String(decoding: try! JSONSerialization.data(withJSONObject: obj), as: UTF8.self)
    }
}
enum DirectQuickVault {
    static var stored = ""
    static var reads = 0
    static var ha: String?
    static func read(_ key: String) -> String? {
        if key == "leapmore-backend" { return stored }
        precondition(key == "ha-credential")
        reads += 1
        return ha
    }
    static func replaceSession(_ previous: String, _ next: String, key: String) -> Bool { fatalError() }
}
final class QuickTransport: NSObject, URLSessionTaskDelegate {}

// Exercise the real URLSession delegate using a memory-only URLProtocol.
enum URLSessionConfiguration {
    static var current: Foundation.URLSessionConfiguration!
    static var ephemeral: Foundation.URLSessionConfiguration {
        let configuration = Foundation.URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FixtureProtocol.self]
        current = configuration
        return configuration
    }
}
final class FixtureProtocol: URLProtocol {
    static var mockHTTPS: String?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let configuration = URLSessionConfiguration.current!
        precondition(!configuration.httpShouldSetCookies && configuration.urlCache == nil)
        let url = request.url!
        precondition(url.scheme == "http" || (url.scheme == "https" && Self.mockHTTPS.map { url.absoluteString.hasPrefix($0 + "/api/") } == true))
        if url.scheme == "http" || request.value(forHTTPHeaderField: "X-LeapMore-Authorization") != nil {
            precondition(configuration.urlCredentialStorage == nil && configuration.httpCookieStorage == nil)
            precondition(!request.httpShouldHandleCookies)
        }
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var bytes = [UInt8](repeating: 0, count: 8192)
            while stream.hasBytesAvailable {
                let n = stream.read(&bytes, maxLength: bytes.count)
                precondition(n >= 0)
                if n == 0 { break }
                data.append(bytes, count: n)
            }
        }
        send(["post": ["url": url.absoluteString, "method": request.httpMethod!,
                        "headers": request.allHTTPHeaderFields!, "body": String(decoding: data, as: UTF8.self)] as Object])
        let reply = parse(readLine()!)
        let response = HTTPURLResponse(url: url, statusCode: reply["status"] as! Int, httpVersion: nil, headerFields: nil)!
        client!.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client!.urlProtocol(self, didLoad: Data((reply["body"] as! String).utf8))
        client!.urlProtocolDidFinishLoading(self)
    }
}

Thread.detachNewThread {
    while let line = readLine() {
        let input = parse(line)
        #if PHONE_FIXTURE
        if input["phone"] != nil {
            do { send(try PhoneFixture.handle(input)) }
            catch { fatalError("Synthetic phone approval failed") }
            continue
        }
        #endif
        let target = input["target"] as! [String]
        DirectQuickVault.stored = DirectQuickRuntime.json(input["connection"]!)
        DirectQuickVault.ha = input["haCredential"] as? String
        FixtureProtocol.mockHTTPS = input["mockHTTPS"] as? Bool == true ? (input["connection"] as? Object)?["url"] as? String : nil
        DirectQuickVault.reads = 0
        let output: String
        if input["diagnostic"] as? Bool == true {
            let vin = BackendTransport.diagnosticVehicleVIN(account: target[0], vehicle: target[1])
            output = DirectQuickRuntime.json(["selected": vin != nil && vin == target[2]])
        } else if let bridge = input["bridge"] as? String {
            let wait = DispatchSemaphore(value: 0)
            var result: String?
            let base = (input["connection"] as! Object)["url"] as! String
            BackendTransport.lanPost(base, body: Data(bridge.utf8), timeout: 10, limit: 17 * 1024 * 1024) { data in
                precondition(result == nil)
                result = data.map { String(decoding: $0, as: UTF8.self) } ?? #"{"error":{"code":"unavailable"}}"#
                wait.signal()
            }
            precondition(wait.wait(timeout: .now() + 12) == .success)
            output = result!
        } else if input["recorder"] as? Bool == true {
            do {
                let device = (input["connection"] as! Object)["deviceId"] as! String
                let state = try BackendTransport.state(account: target[0], device: device, vehicle: target[1],
                                                       vin: target[2], refresh: true)
                output = DirectQuickRuntime.json(["result": state])
            } catch {
                output = DirectQuickRuntime.json(["error": ["code": error.localizedDescription]])
            }
        } else {
            output = BackendTransport.quick(target: DirectQuickRuntime.json(target),
                raw: DirectQuickRuntime.json(input["request"]!), deadline: ProcessInfo.processInfo.systemUptime + 10)
        }
        send(["output": output, "reads": DirectQuickVault.reads])
    }
    exit(0)
}
dispatchMain()
