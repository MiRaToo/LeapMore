import Foundation

// Keep large packages on disk. The serial URLSession delegate queue owns the
// transfer until the file is moved into a private directory for the Files picker.
final class ReleasePackage: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    static let maximumBytes: Int64 = 256 * 1024 * 1024
    private let source: URL
    private let completion: (URL?) -> Void
    private var saved: URL?

    init?(url: String, completion: @escaping (URL?) -> Void) {
        guard let source = URL(string: url), Self.allowed(source) else { return nil }
        self.source = source
        self.completion = completion
    }

    static func allowed(_ url: URL) -> Bool {
        let pattern = #"^https://(?:leapmore\.mirato66\.cloud/downloads/|(?:github\.com/MiRaToo/LeapMore|gitcode\.com/MiraRato/LeapMore)/releases/download/v?[0-9]+\.[0-9]+\.[0-9]+[a-zA-Z0-9.+-]*/)[a-zA-Z0-9][a-zA-Z0-9._+-]{0,180}\.ipa(?:\?v=[a-f0-9]{16})?$"#
        return url.absoluteString.range(of: pattern, options: .regularExpression) != nil
    }

    func start() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 600
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        session.downloadTask(with: source).resume()
        session.finishTasksAndInvalidate()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let url = request.url, url.scheme == "https", url.port == nil, url.user == nil, url.password == nil,
              Self.allowed(url) || (url.host == "release-assets.githubusercontent.com" &&
                                    url.path.hasPrefix("/github-production-release-asset/")) else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        if max(totalBytesWritten, totalBytesExpectedToWrite) > Self.maximumBytes { downloadTask.cancel() }
    }

    // Do not offer an HTML error page, an incomplete response or an unrelated ZIP as an IPA.
    static func validArchive(_ file: URL, expected: Int64) throws -> Bool {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        let size = try handle.seekToEnd()
        guard size >= 52, size <= maximumBytes, expected < 0 || expected == size else { return false }
        try handle.seek(toOffset: 0)
        guard try handle.read(upToCount: 4) == Data([80, 75, 3, 4]) else { return false }
        let tailSize = min(Int(size), 65535 + 22)
        try handle.seek(toOffset: size - UInt64(tailSize))
        guard let tail = try handle.read(upToCount: tailSize),
              let end = tail.range(of: Data([80, 75, 5, 6]), options: .backwards)?.lowerBound,
              end + 22 <= tail.count else { return false }
        func uint(_ offset: Int, _ count: Int) -> Int {
            tail[(end + offset)..<(end + offset + count)].reversed().reduce(0) { ($0 << 8) | Int($1) }
        }
        let offset = uint(16, 4), length = uint(12, 4)
        guard end + 22 + uint(20, 2) == tail.count, length > 0, length <= 16 * 1024 * 1024,
              offset + length == Int(size) - tailSize + end else { return false }
        try handle.seek(toOffset: UInt64(offset))
        guard let entries = try handle.read(upToCount: length), entries.count == length,
              entries.starts(with: [80, 75, 1, 2]) else { return false }
        return entries.range(of: Data("Payload/".utf8)) != nil && entries.range(of: Data(".app/Info.plist".utf8)) != nil
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let response = downloadTask.response as? HTTPURLResponse, response.statusCode == 200,
              (try? Self.validArchive(location, expected: response.expectedContentLength)) == true else { return }
        let manager = FileManager.default
        let folder = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = folder.appendingPathComponent(source.lastPathComponent)
        do {
            try manager.createDirectory(at: folder, withIntermediateDirectories: false)
            try manager.moveItem(at: location, to: file)
            saved = file
        } catch {
            try? manager.removeItem(at: folder)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if error != nil, let file = saved {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            saved = nil
        }
        DispatchQueue.main.async { self.completion(self.saved) }
    }
}
