// Run with native/ios/ReleasePackage.swift on macOS. No network or signing required.
import Foundation

let site = "https://leapmore.mirato66.cloud/downloads/"
let github = "https://github.com/MiRaToo/LeapMore/releases/download/v0.2.1/"
let name = "LeapMore-v0.2.1-ios.ipa"
for link in [site + name + "?v=c1786fa34fee7f16", github + name] {
    precondition(ReleasePackage.allowed(URL(string: link)!))
}
for link in ["http://leapmore.mirato66.cloud/downloads/", "https://other.invalid/downloads/",
             "https://github.com/Other/LeapMore/releases/download/v0.2.1/", site + "../", site + "%2F"] {
    precondition(!ReleasePackage.allowed(URL(string: link + name)!))
}
for bad in [name + "?next=redirect", "release.apk", "test.html", "a.ipa#fragment"] {
    precondition(!ReleasePackage.allowed(URL(string: site + bad)!))
}
let files = FileManager.default
let temp = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
defer { try? files.removeItem(at: temp) }
try files.createDirectory(at: temp.appendingPathComponent("Payload/App.app"), withIntermediateDirectories: true)
try Data("fixture".utf8).write(to: temp.appendingPathComponent("Payload/App.app/Info.plist"))
let zip = Process()
zip.currentDirectoryURL = temp
zip.executableURL = URL(fileURLWithPath: "/usr/bin/zip")
zip.arguments = ["-qr", name, "Payload"]
try zip.run()
zip.waitUntilExit()
precondition(zip.terminationStatus == 0)
let package = temp.appendingPathComponent(name)
let data = try Data(contentsOf: package)
func check(_ expected: Int64) -> Bool { (try? ReleasePackage.validArchive(package, expected: expected)) == true }
precondition(check(Int64(data.count)) && check(-1) && !check(Int64(data.count + 1)))
try data.dropLast().write(to: package)
precondition(!check(-1))
try Data("<html>Error</html>".utf8).write(to: package)
precondition(!check(-1))
print("PASS IPA source allowlist, length, archive and rejected partial/HTML responses")
