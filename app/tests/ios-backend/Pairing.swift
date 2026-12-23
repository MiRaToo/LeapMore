import XCTest

// Installed only in the private copy built by project.rb. All car data is synthetic.
@MainActor
final class Pairing: XCTestCase {
    private let app = XCUIApplication()

    private func label(_ text: String, within seconds: TimeInterval = 18) throws -> XCUIElement {
        let matches = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", text))
        let element = matches.firstMatch
        if !element.waitForExistence(timeout: seconds) {
            saveScreen("Missing UI")
            throw MissingUI.expected(text)
        }
        return element
    }

    private enum MissingUI: Error {
        case expected(String)
    }

    private func saveScreen(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testPairSyntheticAndResume() async throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        let code = try XCTUnwrap(env["LEAPMORE_CHECK_CODE"])
        let port = try XCTUnwrap(env["LEAPMORE_CHECK_PORT"].flatMap(UInt16.init))
        let ha = env["LEAPMORE_CHECK_HA"]
        let lan = env["LEAPMORE_CHECK_LAN"] == "1"
        let kind = ha == nil ? "server" : "ha"
        let car = ha == nil && !lan ? "模拟车 2" : "模拟车 1"
        let invitation = "com.leapmore.app://pair#kind=\(kind)&url=http%3A%2F%2F127.0.0.1%3A\(port)&code=\(code)"
        if lan {
            XCTAssertNil(ha)
            XCTAssertEqual(port, 18123)
            app.launch()
            try label("我知道了", within: 60).tap()
            let connect = try label("连接个人后端")
            if !connect.isHittable { app.swipeUp() }
            connect.tap()
            try label("Home Assistant").tap()
            try label("局域网 HTTP").tap()
            _ = try label("仅连接可信的 HA")
            let address = app.textFields.firstMatch
            XCTAssertTrue(address.waitForExistence(timeout: 12))
            address.tap()
            address.typeText("http://192.168.8.25:18123")
            let ticket = app.secureTextFields.firstMatch
            XCTAssertTrue(ticket.waitForExistence(timeout: 12))
            ticket.tap()
            ticket.typeText(code)
        } else {
            app.open(try XCTUnwrap(URL(string: invitation)))
        }
        if let ha {
            try label("授权 Home Assistant").tap()
            try label("手动输入长期访问令牌").tap()
            let address = try label("HA 地址")
            address.tap()
            address.typeText("http://127.0.0.1:\(port)")
            let token = app.secureTextFields.firstMatch
            XCTAssertTrue(token.waitForExistence(timeout: 12))
            token.tap()
            token.typeText(ha)
            try label("连接并测试").tap()
            _ = try label("验证并查看车辆")
            let ticket = app.secureTextFields.firstMatch
            XCTAssertTrue(ticket.waitForExistence(timeout: 12))
            ticket.tap()
            ticket.typeText(code)
        }
        let view = try label("验证并查看车辆")
        if lan && !view.isHittable { app.swipeUp() }
        view.tap()
        if lan {
            _ = try label("使用局域网 HTTP？")
            saveScreen("LAN consent")
            try label("确认并配对").tap()
            _ = try label("应用内加密")
        }
        _ = try label("确认授权范围")
        saveScreen("Vehicle scope")
        try label("确认连接").tap()
        _ = try label(car)
        try label("进入车辆").tap()
        try label("稍后设置").tap()
        _ = try label("胎压")
        _ = try label("车门已锁")
        saveScreen("First connection")
        app.terminate()
        app.launch()
        _ = try label("胎压")
        _ = try label("车门已锁")
        _ = try label(car)
        saveScreen("After cold launch")

        // Only the isolated loopback QA copy is built with this condition.
        #if LEAPMORE_SIMULATOR_ACCESS && targetEnvironment(simulator)
        if lan && env["LEAPMORE_TEST_AGENT"] != nil {
            try await checkDeviceAccess(env)
            return
        }
        #endif

        let records = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "记录")).firstMatch
        XCTAssertTrue(records.waitForExistence(timeout: 12))
        records.tap()
        _ = try label("3.6")
        saveScreen("Downloaded trips")
        try label("记录设置").tap()
        let management = try label("数据管理")
        if !management.isHittable { app.swipeUp() }
        management.tap()
        let export = try label("导出后端历史档案")
        if !export.isHittable { app.swipeUp() }
        export.tap()
        try label("同步并核对").tap()
        _ = try label("已核对")
        _ = try label("1 段行程")
        _ = try label("1 次充电")
        saveScreen("Archive counts")
        try label("保存档案").tap()
        // Check cancellation even when the opt-in local save test runs next.
        let fileBar = app.navigationBars.containing(.button, identifier: "DOCPicker.actionButton").firstMatch
        let cancel = fileBar.buttons.matching(NSPredicate(format: "label IN %@", ["Cancel", "取消"])).firstMatch
        let picker = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "leapmore-archive-", "leapmore-archive-")).firstMatch
        // Files can omit the name field from its accessibility tree on a fresh
        // simulator. In save mode the runner verifies the actual file name,
        // contents and digest in the previously empty local container.
        let verifyOnDisk = env["LEAPMORE_LOCAL_ARCHIVE_CHECK"] == "1"
        XCTAssertTrue(cancel.waitForExistence(timeout: 60))
        if !verifyOnDisk { XCTAssertTrue(picker.waitForExistence(timeout: 30)) }
        saveScreen("Local save picker")
        cancel.tap()
        XCTAssertTrue(fileBar.waitForNonExistence(timeout: 12))
        let saveAgain = try label("保存档案")
        guard verifyOnDisk else { return }
        saveAgain.tap()
        let save = fileBar.buttons["DOCPicker.actionButton"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 60))
        let enabled = NSPredicate(format: "isEnabled == YES")
        let ready = XCTNSPredicateExpectation(predicate: enabled, object: save)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 30), .completed)
        let localNames = ["On My iPhone", "我的iPhone", "我的 iPhone"]
        let local = fileBar.descendants(matching: .any)
            .matching(NSPredicate(format: "label IN %@", localNames)).firstMatch
        guard localNames.contains(fileBar.identifier) || localNames.contains(fileBar.label)
                || local.waitForExistence(timeout: 4) else {
            throw MissingUI.expected("empty simulator local storage")
        }
        save.tap()
        XCTAssertTrue(fileBar.waitForNonExistence(timeout: 12))
        _ = try label("导出本机记录 CSV")
        XCTAssertTrue(saveAgain.waitForNonExistence(timeout: 12))
        saveScreen("Returned from local save")
    }

    #if LEAPMORE_SIMULATOR_ACCESS && targetEnvironment(simulator)
    private func checkDeviceAccess(_ env: [String: String]) async throws {
        XCTAssertEqual(env["LEAPMORE_CHECK_PORT"], "18123")
        _ = try label("基础车况")
        _ = try label("胎压")
        try await change("foreground")
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.68, dy: 0.19))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.68, dy: 0.48))
        start.press(forDuration: 0.08, thenDragTo: end)
        try await change("manual")
        let review = try label("车图未授权")
        if !review.isHittable { app.swipeUp() }
        review.tap()
        _ = try label("本机授权")
        _ = try label("车辆控制")
        _ = try label("后端已允许本机控车")
        try await change("away")
        XCUIDevice.shared.press(.home)
        try await change("background")
        app.activate()
        try await change("resumed")
        _ = try label("本机授权")
        let blocked = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "未授权"))
        let allowed = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "已授权"))
        let count = blocked.count
        let granted = allowed.count
        XCTAssertGreaterThan(count, 0)
        XCTAssertGreaterThan(granted, 0)
        saveScreen("Control initially granted")
        func change(_ turn: String) async throws {
            let port = try XCTUnwrap(env["LEAPMORE_TEST_AGENT"].flatMap(UInt16.init))
            let test = try XCTUnwrap(URL(string: "http://127.0.0.1:\(port)/\(turn)"))
            var req = URLRequest(url: test)
            req.httpMethod = "POST"
            req.setValue(env["LEAPMORE_TEST_NONCE"], forHTTPHeaderField: "X-Test-Run")
            let (_, result) = try await URLSession.shared.data(for: req)
            XCTAssertEqual((result as? HTTPURLResponse)?.statusCode, 204)
        }
        if env["LEAPMORE_VIEW_EDITS"] == "1" {
            _ = try label("车辆定位")
            _ = try label("车图和媒体")
            XCTAssertGreaterThanOrEqual(count, 2)
            for turn in ["on", "off", "on"] {
                try await change(turn)
                let refresh = try label("刷新授权")
                if !refresh.isHittable { app.swipeUp() }
                refresh.tap()
                _ = try label("授权已刷新")
                app.swipeDown()
                _ = try label("后端已允许本机控车")
                XCTAssertEqual(blocked.count, count - (turn == "on" ? 2 : 0))
                XCTAssertEqual(allowed.count, granted + (turn == "on" ? 2 : 0))
            }
            app.terminate()
            app.launch()
            _ = try label("车门已锁")
            _ = try label("查看车辆位置")
            for name in ["车图未授权", "车辆定位未授权"] {
                XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch.exists)
            }
            try label("我的").tap()
            for text in ["故障诊断", "读取后端诊断"] {
                let item = try label(text)
                for _ in 0..<3 where !item.isHittable { app.swipeUp() }
                XCTAssertTrue(item.isHittable)
                item.tap()
            }
            _ = try label("本车授权已核验")
            return
        }
        for turn in ["offline", "online", "off", "on"] {
            try await change(turn)
            let refresh = try label("刷新授权")
            if !refresh.isHittable { app.swipeUp() }
            refresh.tap()
            if turn == "offline" {
                _ = try label("零跑云暂时无法核实车辆权限")
                _ = try label("待核实")
                _ = try label("后端已允许本机控车")
                app.swipeDown()
                saveScreen("Cloud offline")
                continue
            }
            _ = try label("授权已刷新")
            app.swipeDown()
            _ = try label(turn == "off" ? "后端未允许本机控车" : "后端已允许本机控车")
            _ = try label("车辆控制")
            XCTAssertEqual(blocked.count, count + (turn == "off" ? 1 : 0))
            XCTAssertEqual(allowed.count, granted - (turn == "off" ? 1 : 0))
            saveScreen("Control " + turn)
        }
        app.terminate()
        app.launch()
        _ = try label("基础车况")
        try label("车图未授权").tap()
        _ = try label("本机授权")
        _ = try label("后端已允许本机控车")
        XCTAssertEqual(blocked.count, count)
        XCTAssertEqual(allowed.count, granted)
        try label("返回").tap()
        let rec = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "记录")).firstMatch
        XCTAssertTrue(rec.waitForExistence(timeout: 12), "Records tab missing after access check")
        rec.tap()
        _ = try label("3.6")
        saveScreen("Retained records")

        app.terminate()
        let fixturePIN = try XCTUnwrap(env["LEAPMORE_SYNTHETIC_PIN"])
        XCTAssertEqual(fixturePIN.count, 6)
        app.launch()
        _ = try label("模拟车 1")
        _ = try label("基础车况")
        let delayed = try label("上报延迟")
        XCTAssertFalse(app.staticTexts["车辆上报"].exists)
        XCTAssertFalse(app.staticTexts["后端接收"].exists)
        let find = try label("鸣笛寻车")
        let restored = Date().addingTimeInterval(15)
        while !find.isEnabled && Date() < restored {
            try await Task.sleep(for: .milliseconds(180))
        }
        XCTAssertTrue(delayed.exists, "The fixture should still show the delayed report")
        saveScreen("Delayed vehicle report")
        let window = try label("车窗")
        XCTAssertTrue(window.isEnabled, "Backend preflight must be available for a delayed parked C10")
        window.tap()
        _ = try label("微开")
        _ = try label("半开")
        try label("全关").tap() // already selected on the synthetic C10
        if !find.isHittable { app.swipeUp() }
        XCTAssertTrue(find.isEnabled, "A delayed parked report must allow preflight")
        find.tap()
        _ = try label("确认发送")
        _ = try label("后端会在发送前自动查询车况")
        let password = app.secureTextFields.firstMatch
        if password.waitForExistence(timeout: 10) {
            password.tap()
            password.typeText(fixturePIN)
        }
        let confirm = try label("确认发送")
        let authReady = Date().addingTimeInterval(12)
        while !confirm.isEnabled && Date() < authReady {
            try await Task.sleep(for: .milliseconds(180))
        }
        XCTAssertTrue(confirm.isEnabled, "Confirmation stayed disabled after entering the test PIN")
        confirm.tap()
        let confirmation = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "车端已确认")).firstMatch
        let deadline = Date().addingTimeInterval(12)
        while Date() < deadline {
            if confirmation.exists {
                saveScreen("Simulated C10 command receipt")
                return
            }
            try await Task.sleep(for: .milliseconds(60))
        }
        saveScreen("No command confirmation")
        XCTFail("Expected simulated vehicle acknowledgement")
    }
    #endif
}
