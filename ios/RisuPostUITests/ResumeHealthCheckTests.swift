import XCTest

final class ResumeHealthCheckTests: XCTestCase {
    func testLateSuccessAndFailureCannotEndNewVisitWithSameToken() {
        var check = ResumeHealthCheck()
        let old = check.begin(token: "same")
        let fresh = check.begin(token: "same")
        XCTAssertNotEqual(old, fresh)
        XCTAssertFalse(check.accepts(old, token: "same"))
        XCTAssertEqual(check.result(for: old, healthy: true), .stop)
        XCTAssertEqual(check.result(for: old, healthy: false), .stop)
        XCTAssertTrue(check.accepts(fresh, token: "same"))
        XCTAssertEqual(check.result(for: fresh, healthy: true), .stop)
        XCTAssertFalse(check.accepts(fresh, token: "same"))
    }

    func testBackgroundAndServerReplacementInvalidateChecks() {
        var check = ResumeHealthCheck()
        let pendingSave = check.begin(token: "original")
        XCTAssertFalse(check.accepts(pendingSave, token: "replacement"))
        check.cancel()
        XCTAssertFalse(check.accepts(pendingSave, token: "original"))
        let visit = check.begin(token: "replacement")
        guard case let .retry(delayed, _) = check.result(for: visit, healthy: false) else {
            return XCTFail("First failure should schedule a retry")
        }
        check.cancel()
        XCTAssertFalse(check.accepts(delayed, token: "replacement"))
        XCTAssertEqual(check.result(for: delayed, healthy: false), .stop)
    }

    func testStaleThirdFailureCannotRestartANewVisit() {
        var check = ResumeHealthCheck()
        let first = check.begin(token: "same")
        guard case let .retry(second, _) = check.result(for: first, healthy: false),
              case let .retry(third, _) = check.result(for: second, healthy: false) else {
            return XCTFail("Expected two retries")
        }
        let fresh = check.begin(token: "same")
        XCTAssertEqual(check.result(for: third, healthy: false), .stop)
        XCTAssertTrue(check.accepts(fresh, token: "same"))
    }

    func testOnlyCurrentVisitCanRestartOnceAfterThreeFailures() {
        var check = ResumeHealthCheck()
        let first = check.begin(token: "same")
        guard case let .retry(second, firstDelay) = check.result(for: first, healthy: false),
              case let .retry(third, secondDelay) = check.result(for: second, healthy: false) else {
            return XCTFail("Expected two retries")
        }
        XCTAssertEqual(firstDelay, 1)
        XCTAssertEqual(secondDelay, 2)
        XCTAssertFalse(check.accepts(second, token: "same"))
        XCTAssertTrue(check.accepts(third, token: "same"))
        XCTAssertEqual(check.result(for: third, healthy: false), .restart)
        XCTAssertEqual(check.result(for: third, healthy: false), .stop)
    }
}
