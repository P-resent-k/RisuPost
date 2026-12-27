import Foundation
import XCTest

/// Exercise the exact app scheduler with a manual clock. No app launch, actual
/// memory pressure, sleep, or live database is needed for these cases.
final class IdleMemoryTrimTests: XCTestCase {
    private var time = ContinuousClock().now
    private var scheduled: [(deadline: DispatchTime, work: DispatchWorkItem)] = []
    private var releases = 0
    private lazy var trim = IdleMemoryTrim(
        now: { [unowned self] in self.time },
        schedule: { [unowned self] deadline, work in self.scheduled.append((deadline, work)) },
        release: { [unowned self] in self.releases += 1 }
    )

    func testStartupBusyAndFailedSavesKeepCaches() throws {
        XCTAssertNil(trim.prepareForFlush(pageBusy: false))
        trim.pageReady = true
        XCTAssertNil(trim.prepareForFlush(pageBusy: true))
        let saved = try XCTUnwrap(trim.prepareForFlush(pageBusy: false))
        saved(false)
        XCTAssertTrue(scheduled.isEmpty)
    }

    func testSuccessfulSaveDefersCleanupFromBackgroundEntry() throws {
        trim.pageReady = true
        let earliest = DispatchTime.now() + .seconds(5)
        let saved = try XCTUnwrap(trim.prepareForFlush(pageBusy: false))
        let latest = DispatchTime.now() + .seconds(5)
        XCTAssertTrue(scheduled.isEmpty)
        saved(true)
        let request = try XCTUnwrap(scheduled.first)
        XCTAssertGreaterThanOrEqual(request.deadline.uptimeNanoseconds, earliest.uptimeNanoseconds)
        XCTAssertLessThanOrEqual(request.deadline.uptimeNanoseconds, latest.uptimeNanoseconds)
        XCTAssertEqual(releases, 0)
        time = time.advanced(by: .seconds(5))
        request.work.perform()
        XCTAssertEqual(releases, 1)
    }

    func testReturnDuringSaveOrAfterSchedulingCancelsCleanup() throws {
        trim.pageReady = true
        let old = try XCTUnwrap(trim.prepareForFlush(pageBusy: false))
        trim.cancel()
        old(true)
        XCTAssertTrue(scheduled.isEmpty)

        let saved = try XCTUnwrap(trim.prepareForFlush(pageBusy: false))
        saved(true)
        trim.cancel()
        let work = try XCTUnwrap(scheduled.first?.work)
        XCTAssertTrue(work.isCancelled)
        work.perform()
        XCTAssertEqual(releases, 0)
    }

    func testNewSaveOrPageReloadSupersedesOldWork() throws {
        trim.pageReady = true
        let first = try XCTUnwrap(trim.prepareForFlush(pageBusy: false))
        first(true)
        let next = try XCTUnwrap(trim.prepareForFlush(pageBusy: false))
        next(true)
        XCTAssertEqual(scheduled.count, 2)
        XCTAssertTrue(try XCTUnwrap(scheduled.first?.work).isCancelled)
        XCTAssertFalse(try XCTUnwrap(scheduled.last?.work).isCancelled)
        trim.pageReady = false
        XCTAssertTrue(try XCTUnwrap(scheduled.last?.work).isCancelled)
    }

    func testSuspendedTimerIsDiscardedBeforeForegroundCallback() throws {
        trim.pageReady = true
        let saved = try XCTUnwrap(trim.prepareForFlush(pageBusy: false))
        saved(true)
        time = time.advanced(by: .seconds(60))
        try XCTUnwrap(scheduled.first?.work).perform()
        XCTAssertEqual(releases, 0)
    }
}
