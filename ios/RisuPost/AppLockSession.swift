/// App lock applies to one scene. Never persist an unlocked session or
/// accept an authentication result after this scene has left the foreground.
struct AppLockSession {
    enum Action { case enable, disable, unlock }
    struct Attempt: Equatable {
        let action: Action
        fileprivate let serial: Int
    }

    private(set) var enabled: Bool
    private(set) var locked: Bool
    private(set) var active = false
    private(set) var attempt: Attempt?
    private var promptOnReturn: Bool
    private var serial = 0
    var covered: Bool { locked || (enabled && !active) || attempt != nil }

    init(enabled: Bool) {
        self.enabled = enabled
        locked = enabled
        promptOnReturn = enabled
    }

    mutating func activate() -> Bool {
        active = true
        defer { promptOnReturn = false }
        return locked && attempt == nil && promptOnReturn
    }

    // LocalAuthentication itself can temporarily deactivate a scene.
    mutating func resign() { active = false }

    mutating func background() {
        active = false
        attempt = nil
        locked = enabled
        promptOnReturn = enabled
    }

    mutating func lockNow() {
        guard enabled, active, attempt == nil else { return }
        locked = true
        promptOnReturn = false
    }

    mutating func begin(_ action: Action) -> Attempt? {
        guard active, attempt == nil else { return nil }
        switch action {
        case .enable: guard !enabled && !locked else { return nil }
        case .disable: guard enabled && !locked else { return nil }
        case .unlock: guard enabled && locked else { return nil }
        }
        serial += 1
        let ticket = Attempt(action: action, serial: serial)
        attempt = ticket
        return ticket
    }

    mutating func finish(_ ticket: Attempt, verified: Bool) -> Bool {
        guard attempt == ticket else { return false }
        attempt = nil
        guard verified else { return false }
        if ticket.action != .unlock { enabled = ticket.action == .enable }
        locked = false
        return true
    }
}
