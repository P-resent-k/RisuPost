import Foundation

/// Main-thread state for one visit to the foreground. A healthy HTTP response
/// or a failed retry can arrive after a later visit with the same server token.
struct ResumeHealthCheck {
    struct Request: Equatable {
        fileprivate let visit: UUID
        fileprivate let token: String
        let attempt: Int
    }

    enum Action: Equatable {
        case stop
        case retry(Request, after: TimeInterval)
        case restart
    }

    private static let delays: [TimeInterval] = [1, 2]
    private var current: Request?

    mutating func begin(token: String) -> Request {
        let request = Request(visit: UUID(), token: token, attempt: 0)
        current = request
        return request
    }

    mutating func cancel() {
        current = nil
    }

    func accepts(_ request: Request, token: String) -> Bool {
        current == request && request.token == token
    }

    mutating func result(for request: Request, healthy: Bool) -> Action {
        guard current == request else { return .stop }
        current = nil
        if healthy { return .stop }
        guard request.attempt < Self.delays.count else { return .restart }
        let next = Request(visit: request.visit, token: request.token, attempt: request.attempt + 1)
        current = next
        return .retry(next, after: Self.delays[request.attempt])
    }
}
