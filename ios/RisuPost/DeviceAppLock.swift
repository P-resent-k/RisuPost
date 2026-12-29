import UIKit
import LocalAuthentication
import UserNotifications

enum DevicePrivacy {
    static var enabled: Bool {
        get { UserDefaults.standard.bool(forKey: "appLockEnabled") }
        set { UserDefaults.standard.set(newValue, forKey: "appLockEnabled") }
    }
}

/// A separate native window covers both the WKWebView and any presented
/// controller before the system takes the app-switcher snapshot.
@MainActor
final class DeviceAppLock {
    private let content: UIWindow
    private let shield: UIWindow
    private let screen = LockScreen()
    private var session = AppLockSession(enabled: DevicePrivacy.enabled)
    private var authentication: LAContext?
    private var error = ""
    var changed: ((String) -> Void)?
    var covered: Bool { session.covered }
    private var available: Bool {
        LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
    }

    init(content: UIWindow, scene: UIWindowScene) {
        self.content = content
        shield = UIWindow(windowScene: scene)
        shield.windowLevel = .alert + 1
        shield.backgroundColor = Theme.background
        shield.rootViewController = screen
        screen.request = { [weak self] in self?.start(.unlock) }
    }

    func activate() {
        let needsPrompt = session.activate()
        display()
        if needsPrompt && available { start(.unlock) }
    }

    func resign() {
        session.resign()
        display()
    }

    func background() {
        session.background()
        authentication?.invalidate()
        authentication = nil
        display()
    }

    func command(_ value: String) {
        if value == "status" { publish(); return }
        guard !covered && session.active else { return }
        switch value {
        case "enable": start(.enable)
        case "disable": start(.disable)
        case "lock":
            session.lockNow()
            display()
        default: break
        }
    }

    private func publish() {
        let status: [String: Any] = [
            "enabled": session.enabled, "available": available,
            "pending": session.attempt != nil, "error": error
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: status),
              let json = String(data: data, encoding: .utf8) else { return }
        changed?(json)
    }

    func display() {
        if covered {
            content.endEditing(true)
            content.isUserInteractionEnabled = false
            content.accessibilityElementsHidden = true
            if shield.isHidden { shield.makeKeyAndVisible() }
            screen.refresh(available: available, waiting: session.attempt != nil, failed: !error.isEmpty)
        } else if !shield.isHidden {
            shield.isHidden = true
            content.isUserInteractionEnabled = true
            content.accessibilityElementsHidden = false
            content.makeKeyAndVisible()
        }
        publish()
    }

    private func start(_ action: AppLockSession.Action) {
        guard let ticket = session.begin(action) else { return }
        let context = LAContext()
        authentication = context
        error = ""
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else {
            finish(ticket, verified: false)
            return
        }
        display()
        let reason: String
        switch action {
        case .enable: reason = LockScreen.t("RisuPost 앱 잠금을 켭니다.", "Enable RisuPost app lock.")
        case .disable: reason = LockScreen.t("RisuPost 앱 잠금을 끕니다.", "Disable RisuPost app lock.")
        case .unlock: reason = LockScreen.t("RisuPost 대화를 엽니다.", "Unlock your RisuPost chats.")
        }
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { [weak self] ok, _ in
            DispatchQueue.main.async { self?.finish(ticket, verified: ok) }
        }
    }

    private func finish(_ ticket: AppLockSession.Attempt, verified: Bool) {
        guard session.attempt == ticket else { return }
        authentication = nil
        if session.finish(ticket, verified: verified) {
            if ticket.action != .unlock {
                DevicePrivacy.enabled = session.enabled
                if session.enabled {
                    let center = UNUserNotificationCenter.current()
                    center.removePendingNotificationRequests(withIdentifiers: ["reply"])
                    center.removeDeliveredNotifications(withIdentifiers: ["reply"])
                }
            }
            error = ""
        } else {
            error = "failed"
        }
        display()
    }
}

private final class LockScreen: UIViewController {
    var request: (() -> Void)?
    private let hint = UILabel()
    private let unlock = UIButton(type: .system)
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    static func t(_ ko: String, _ en: String) -> String {
        Locale.preferredLanguages.first?.hasPrefix("ko") == true ? ko : en
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.background
        let brand = UILabel()
        brand.text = "RisuPost"
        brand.font = .preferredFont(forTextStyle: .headline)
        brand.textColor = UIColor(red: 0.98, green: 0.57, blue: 0.66, alpha: 1)
        let title = UILabel()
        title.font = .preferredFont(forTextStyle: .title2)
        title.text = Self.t("앱이 잠겨 있습니다", "App locked")
        title.textColor = .white
        hint.textColor = UIColor(white: 0.83, alpha: 1)
        hint.font = .preferredFont(forTextStyle: .body)
        for label in [brand, title, hint] {
            label.numberOfLines = 0
            label.textAlignment = .center
            label.adjustsFontForContentSizeCategory = true
        }
        var config = UIButton.Configuration.filled()
        config.title = Self.t("잠금 해제", "Unlock")
        config.baseBackgroundColor = UIColor(red: 0.70, green: 0.14, blue: 0.29, alpha: 1)
        config.baseForegroundColor = .white
        config.cornerStyle = .large
        config.contentInsets = NSDirectionalEdgeInsets(top: 14, leading: 46, bottom: 14, trailing: 46)
        unlock.configuration = config
        unlock.accessibilityIdentifier = "risupost.unlock"
        unlock.addAction(UIAction { [weak self] _ in self?.request?() }, for: .touchUpInside)

        let stack = UIStackView(arrangedSubviews: [brand, title, hint, unlock])
        stack.axis = .vertical
        stack.spacing = 18
        stack.alignment = .center
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        scroll.addSubview(stack)
        let safe = view.safeAreaLayoutGuide
        let layout = scroll.contentLayoutGuide
        let frame = scroll.frameLayoutGuide
        let center = stack.centerYAnchor.constraint(equalTo: frame.centerYAnchor)
        center.priority = .defaultHigh
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: safe.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            layout.widthAnchor.constraint(equalTo: frame.widthAnchor),
            stack.centerXAnchor.constraint(equalTo: layout.centerXAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: layout.widthAnchor, constant: -48),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 400),
            stack.topAnchor.constraint(greaterThanOrEqualTo: layout.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(equalTo: layout.bottomAnchor, constant: -24),
            center
        ])
    }

    func refresh(available: Bool, waiting: Bool, failed: Bool) {
        loadViewIfNeeded()
        unlock.isEnabled = !waiting
        if !available {
            hint.text = Self.t("기기 설정에서 암호를 등록한 뒤 다시 시도하세요.", "Set a device passcode in Settings and try again.")
        } else if waiting {
            hint.text = Self.t("기기에서 인증해 주세요.", "Authenticate on your device.")
        } else if failed {
            hint.text = Self.t("인증하지 못했습니다. 다시 시도하세요.", "Could not verify. Try again.")
        } else {
            hint.text = Self.t("생체 인증이나 기기 암호로 대화를 엽니다.", "Use biometrics or your passcode to see your chats.")
        }
    }
}
