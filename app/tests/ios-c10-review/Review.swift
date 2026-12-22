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
        try require("最低胎压", timeout: 34)
        try require("更新于")
        try require("旋转首页车模", timeout: 45)
        try await pause(0.7)
    }

    func tab(_ name: String) throws {
        let target = app.buttons.matching(NSPredicate(format: "label == %@", name)).firstMatch
        guard target.waitForExistence(timeout: 8) else {
            shot("missing-tab-" + name)
            throw Failure.missing(name)
        }
        target.tap()
    }

    func openAppearance() async throws {
        try tab("我的")
        try require("车辆外观").tap()
        if !part("显示模式").waitForExistence(timeout: 2) {
            try require("外观设置", exact: true).tap()
        }
        try require("显示模式")
        try await pause(0.35)
    }

    func setDisplay(staticImage: Bool) async throws {
        try await openAppearance()
        if staticImage {
            try require("旋转 3D 车模", timeout: 40)
            shot("06-appearance")
            try require("2D 车图", exact: true).tap()
            try require("2D 图片来源")
            if !part("使用本机 C10").waitForExistence(timeout: 1) {
                try require("自动获取", exact: true).tap()
                try require("使用本机 C10")
            }
            try await pause(0.6)
            shot("07-source")
        } else {
            try require("3D 车模", exact: true).tap()
            try require("旋转 3D 车模", timeout: 40)
        }
        try require("返回", exact: true).tap()
        try await pause(0.55)
        if !part("最低胎压").exists { try tab("车辆") }
        if staticImage {
            try require("车辆外观", exact: true)
            try require("最低胎压")
            try await pause(0.7)
        } else {
            try await ready()
        }
    }

    func testOpenModel() async throws {
        continueAfterFailure = false
        app.launch()
        try require("最低胎压", timeout: 30)
        if part("车辆外观", exact: true).waitForExistence(timeout: 3) {
            shot("00-existing-static")
            try await setDisplay(staticImage: false)
        }
        try await ready()
        shot("00-model")
    }

    func testHome() async throws {
        continueAfterFailure = false
        app.launch()
        try await ready()
        XCTAssertFalse(part("切换 2D 车图").exists)
        XCTAssertFalse(part("后端接收", exact: true).exists)
        XCTAssertFalse(part("车辆上报", exact: true).exists)
        shot("01-home")
        let begin = app.coordinate(withNormalizedOffset: CGVector(dx: 0.34, dy: 0.34))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.60, dy: 0.34))
        begin.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.4)
        try await pause(1.4)
        shot("02-orbit")
        end.doubleTap()
        try await pause(1.2)
        shot("03-reset")
        try await setDisplay(staticImage: true)
        shot("04-static")
        try await setDisplay(staticImage: false)
        shot("05-restored")
    }

    func switchTo(_ car: String) async throws {
        let from = car == "模拟车 1" ? "模拟车 2" : "模拟车 1"
        try require(from, exact: true).tap()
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
        let first = part("模拟车 1", exact: true).exists
        try await switchTo(first ? "模拟车 2" : "模拟车 1")
        shot("10-other-car")
        try await setDisplay(staticImage: true)
        shot("11-other-static")
        app.terminate()
        app.launch()
        try require("车辆外观", exact: true, timeout: 25)
        try require("最低胎压")
        shot("12-static-restart")
        try await setDisplay(staticImage: false)
        try await switchTo(first ? "模拟车 1" : "模拟车 2")
        shot("13-first-car")
    }

    func pull(_ y: CGFloat) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.68, dy: y))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.68, dy: y + 0.25))
        start.press(forDuration: 0.06, thenDragTo: end, withVelocity: .fast, thenHoldForDuration: 0)
    }

    func testReview() async throws {
        continueAfterFailure = false
        app.launch()
        try await ready()
        try require("最低胎压").tap()
        try require("设置范围")
        try await pause(0.8)
        shot("24-tires")
        try require("最低胎压").tap()
        try await ready()
        try require("充电管理", exact: true).tap()
        try require("预约充电")
        shot("25-charge")
        try require("返回", exact: true).tap()
        try await ready()
        try require("车辆控制", exact: true).tap()
        try require("一键备车")
        shot("26-control")
        try require("关闭", exact: true).tap()
        try await pause(0.5)
        try tab("我的")
        try require("账号与连接")
        try await pause(0.5)
        shot("27-mine")
        try require("账号与连接").tap()
        try require("车辆上报")
        try require("后端接收")
        try require("断开这部手机")
        try await pause(0.5)
        shot("28-account")
        try require("返回", exact: true).tap()
        try require("车辆管理").tap()
        try require("当前车辆设置")
        try await pause(0.5)
        shot("29-vehicles")
        try require("车辆授权").tap()
        try require("本机授权")
        try await pause(0.5)
        shot("30-permissions")
        try require("返回", exact: true).tap()
        try require("当前车辆设置")
        try require("返回", exact: true).tap()
        try require("记录同步").tap()
        try require("数据管理")
        try await pause(0.5)
        shot("31-sync")
        try require("数据管理").tap()
        try require("导出本机记录 CSV")
        try require("清除本机记录")
        try await pause(0.5)
        shot("32-management")
        try require("返回", exact: true).tap()
        try require("记录同步")
        try require("返回", exact: true).tap()
        try require("账号与连接")
        try tab("统计")
        try require("本月行驶")
        try await pause(0.7)
        shot("33-stats")
        try tab("车辆")
        try await ready()
    }

    func testTireViews() async throws {
        continueAfterFailure = false
        app.launch()
        try await ready()
        XCTAssertFalse(part("设置范围").exists)
        shot("40-home")
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.36, dy: 0.34))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.56, dy: 0.31))
        start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.35)
        try await pause(0.7)
        shot("41-custom")
        try require("最低胎压").tap()
        try require("设置范围")
        try await pause(0.8)
        XCTAssertFalse(part("旋转首页车模").exists)
        shot("42-top")
        try require("设置范围").tap()
        try require("保存范围")
        shot("43-range")
        try require("关闭", exact: true).tap()
        try require("设置范围")
        try require("最低胎压").tap()
        try await ready()
        XCTAssertFalse(part("设置范围").exists)
        shot("44-return")
        end.doubleTap()
        try await pause(0.7)
        try await setDisplay(staticImage: true)
        shot("45-static")
        try require("最低胎压").tap()
        try require("设置范围")
        try await pause(0.5)
        shot("46-diagram")
        try require("最低胎压").tap()
        try require("车辆外观", exact: true)
        XCTAssertFalse(part("设置范围").exists)
        try await pause(0.5)
        shot("47-static-return")
        try await setDisplay(staticImage: false)
    }

    func testPull() async throws {
        continueAfterFailure = false
        app.launch()
        try await ready()
        pull(0.19)
        try require("车况已更新", timeout: 4)
        shot("34-pull")
        try tab("记录")
        try require("记录设置")
        try await pause(0.65)
        shot("35-records")
        pull(0.22)
        try require("已刷新行程记录", timeout: 5)
        shot("36-pull-records")
        try tab("统计")
        try require("编辑", exact: true)
        try await pause(0.6)
        pull(0.19)
        try require("已刷新统计", timeout: 8)
        shot("37-pull-stats")
        try tab("车辆")
        try await ready()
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
        try await setDisplay(staticImage: true)
        shot("19-night-static")
        try await pause(7.5)
        shot("20-night-update")
        try await setDisplay(staticImage: false)
        try await openAppearance()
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
