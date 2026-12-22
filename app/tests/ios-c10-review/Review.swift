import XCTest

@MainActor
final class ReviewC10: XCTestCase {
    let app = XCUIApplication()
    enum Failure: Error { case missing(String) }
    func part(_ name: String, exact: Bool = false) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: exact ? "label == %@" : "label CONTAINS %@", name))
            .firstMatch
    }
    func shot(_ name: String) {
        let item = XCTAttachment(screenshot: app.screenshot())
        item.name = name
        item.lifetime = .keepAlways
        add(item)
    }
    @discardableResult func require(_ name: String, exact: Bool = false, timeout: TimeInterval = 15) throws -> XCUIElement {
        let found = part(name, exact: exact)
        guard found.waitForExistence(timeout: timeout) else {
            shot("missing-" + name)
            throw Failure.missing(name)
        }
        return found
    }
    func pause(_ seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1e9))
    }
    func ready() async throws {
        try require("后端接收", timeout: 34)
        try require("切换 2D 车图", timeout: 12)
        try require("旋转首页车模", timeout: 45)
        try await pause(0.6)
    }
    func testHome() async throws {
        continueAfterFailure = false
        app.launch()
        try await ready()
        shot("01-home")
        let begin = app.coordinate(withNormalizedOffset: CGVector(dx: 0.34, dy: 0.34))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.60, dy: 0.34))
        begin.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.4)
        try await pause(1.4)
        shot("02-orbit")
        end.doubleTap()
        try await pause(1.2)
        shot("03-reset")
        try require("切换 2D 车图").tap()
        try require("切换 3D 车模")
        try require("车辆外观", exact: true)
        try require("后端接收")
        try await pause(0.8)
        shot("04-static")
        try require("切换 3D 车模").tap()
        try await ready()
        shot("05-restored")
    }
    func switchTo(_ car: String) async throws {
        try require("切换车辆", exact: true).tap()
        try require("我的车辆", exact: true)
        shot("fleet-" + car)
        try require(car).tap()
        if part("稍后设置").waitForExistence(timeout: 2) { try require("稍后设置").tap() }
        try require(car, exact: true)
        try await ready()
    }
    func testAppearance() async throws {
        continueAfterFailure = false
        app.launch()
        try await ready()
        try require("我的", exact: true).tap()
        try require("车辆外观").tap()
        try require("旋转 3D 车模")
        try await pause(0.7)
        shot("06-appearance")
        try require("切换静态图").tap()
        try require("2D 图片来源")
        try await pause(0.7)
        shot("07-source")
        if !part("使用本机 C10").exists {
            try require("自动获取", exact: true).tap()
            try require("使用本机 C10")
        }
        try await pause(0.6)
        shot("08-auto")
        try require("切换 3D 车模").tap()
        try require("旋转 3D 车模", timeout: 32)
        app.terminate()
        app.launch()
        try await ready()
        try require("切换 2D 车图").tap()
        try require("车辆外观", exact: true)
        try await pause(0.5)
        shot("09-home-static")
        try require("切换 3D 车模").tap()
        try await ready()
        let first = part("模拟车 1", exact: true).exists
        try await switchTo(first ? "模拟车 2" : "模拟车 1")
        shot("10-other-car")
        try require("切换 2D 车图").tap()
        try require("车辆外观", exact: true)
        try require("后端接收")
        shot("11-other-static")
        app.terminate()
        app.launch()
        try require("切换 3D 车模", timeout: 25)
        try require("车辆外观", exact: true)
        try require("后端接收")
        shot("12-static-restart")
        try require("切换 3D 车模").tap()
        try await ready()
        try await switchTo(first ? "模拟车 1" : "模拟车 2")
        shot("13-first-car")
    }
    var storedForTest = false
    func authorizeFixture() async throws {
        let send = try require("确认发送", exact: true, timeout: 6)
        let field = app.secureTextFields.firstMatch
        if field.waitForExistence(timeout: 1.5) {
            storedForTest = storedForTest || part("验证通过后加密保存到本机").exists
            field.tap()
            field.typeText("246810")
            try await pause(0.4)
            if !send.isHittable { try require("确认", timeout: 2).tap() }
        }
        guard send.isEnabled else { shot("blocked"); throw Failure.missing("send") }
        send.tap()
        try await pause(4.6)
    }
    func forgetFixture() async throws {
        try require("我的", exact: true).tap()
        try require("车辆管理").tap()
        try await pause(0.8)
        let row = part("车辆操作密码")
        if !row.exists || !row.isHittable { app.swipeUp() }
        try require("车辆操作密码").tap()
        if part("移除本机密码").waitForExistence(timeout: 3) {
            try require("移除本机密码").tap()
        }
        try require("本机未保存操作密码")
    }
    func fixtureHome() async throws {
        app.launch()
        try await ready()
        try require("模拟车 1", exact: true)
        try require("已驻车")
        try require("车门已锁")
    }
    func testBody() async throws {
        continueAfterFailure = false
        try await fixtureHome()
        shot("14-closed")
        try require("打开后备箱", exact: true).tap()
        try await authorizeFixture()
        try require("关闭后备箱", exact: true)
        shot("15-tailgate")
        try require("车窗", exact: true).tap()
        try require("半开", exact: true).tap()
        try await authorizeFixture()
        try require("关闭后备箱", exact: true)
        try await pause(1.5)
        shot("16-half")
        try require("车窗", exact: true).tap()
        try require("全关", exact: true).tap()
        try await authorizeFixture()
        shot("17-windows-closed")
        try require("关闭后备箱", exact: true).tap()
        try await authorizeFixture()
        try require("打开后备箱", exact: true)
        try await pause(1)
        shot("18-restored")
        if storedForTest {
            print("Restoring empty fixture credential")
            try await forgetFixture()
            app.terminate()
        }
    }
    func testNightAndZoom() async throws {
        continueAfterFailure = false
        app.launch()
        try await ready()
        try require("切换 2D 车图").tap()
        try require("车辆外观", exact: true)
        try require("后端接收")
        shot("19-night-static")
        try await pause(7.5)
        shot("20-night-update")
        try require("切换 3D 车模").tap()
        try await ready()
        try require("我的", exact: true).tap()
        try require("车辆外观").tap()
        let orbit = try require("旋转 3D 车模")
        try await pause(0.8)
        shot("21-before-pinch")
        orbit.pinch(withScale: 1.4, velocity: 1.2)
        try await pause(0.8)
        shot("22-zoomed")
        orbit.doubleTap()
        try await pause(1.3)
        shot("23-reset")
        app.terminate()
        app.launch()
        try await ready()
    }
}
