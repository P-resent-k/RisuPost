import Foundation

/// Main-thread lifecycle decisions. The returned completion and the work item
/// can run on other queues, so neither reads the mutable state below.
final class IdleMemoryTrim {
    typealias Schedule = (DispatchTime, DispatchWorkItem) -> Void
    private let now: () -> ContinuousClock.Instant
    private let schedule: Schedule
    private let release: () -> Void
    private var pending: DispatchWorkItem?
    var pageReady = false {
        didSet { if !pageReady { cancel() } }
    }

    init(now: @escaping () -> ContinuousClock.Instant = { ContinuousClock().now },
         schedule: @escaping Schedule, release: @escaping () -> Void) {
        self.now = now
        self.schedule = schedule
        self.release = release
    }

    func cancel() {
        pending?.cancel()
        pending = nil
    }

    /// Arm before the flush starts so a quick return can cancel even a slow
    /// save. Keep the system's background task only for the save, never a timer.
    func prepareForFlush(pageBusy: Bool) -> ((Bool) -> Void)? {
        cancel()
        guard pageReady, !pageBusy else { return nil }
        let deadline = DispatchTime.now() + .seconds(5)
        let expires = now().advanced(by: .seconds(8))
        let work = DispatchWorkItem { [now, release] in
            // Continuous time includes device sleep. Discard suspended work
            // that wakes up before UIKit delivers its foreground callback.
            guard now() <= expires else { return }
            release()
        }
        pending = work
        return { [schedule] saved in
            guard saved, !work.isCancelled else { return }
            schedule(deadline, work)
        }
    }
}
