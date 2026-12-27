import Foundation
import Network
import Security
import UIKit
import AVFoundation

/// The Rust server inside this process (librisupost_ios.a, risupost_ios.h).
/// Same role as Android's ServerService + NativeServer: start it, keep one
/// port for good (the page's IndexedDB/localStorage belong to the origin
/// http://127.0.0.1:<port>), flush when the app leaves, restart it when it
/// stopped answering while the app was suspended.
///
/// Lifecycle and listeners are main-thread only. Blocking server operations
/// run on `queue`, memory warnings have their own queue so a slow save cannot delay them.
final class ServerHost {
    static let shared = ServerHost()

    enum State: Equatable {
        case stopped
        case starting
        case ready(port: Int)
        case failed(String)
    }

    /// Same range as the Android shell (clear of 6001, which a PocketRisu would use).
    static let firstPort: UInt16 = 6117
    static let portAttempts: UInt16 = 20
    private static let portKey = "serverPort"
    private static let flushTimeoutMs: UInt64 = 5_000
    private static let stopTimeoutMs: UInt64 = 8_000

    private(set) var state: State = .stopped
    /// Per-start secret the page signs in with (window.__RISUPOST_SHELL__).
    private(set) var shellToken = ""
    /// Listeners (main thread) for every state change.
    private var listeners: [(State) -> Void] = []

    let dataDir: URL
    let payloadZip: URL?
    private let queue = DispatchQueue(label: "dev.risupost.ios.server", qos: .userInitiated)
    private let memoryQueue = DispatchQueue(label: "dev.risupost.ios.memory", qos: .userInitiated)
    private lazy var idleTrim = IdleMemoryTrim(
        schedule: { [memoryQueue = self.memoryQueue] deadline, work in
            memoryQueue.asyncAfter(deadline: deadline, execute: work)
        },
        release: { _ = risupost_ios_release_if_hidden() }
    )
    private let networkMonitor = NWPathMonitor()
    private var generationTask: UIBackgroundTaskIdentifier = .invalid
    private var prepared = false
    private var player: AVAudioPlayer?
    private var deadline: DispatchWorkItem?
    private var generationActive = false

    // Start before suspension. Never compete with another app for audio focus.
    func protectGeneration() {
        guard generationActive, player == nil else { return }
        let session = AVAudioSession.sharedInstance()
        do {
            var wave = Data("RIFF".utf8)
            func number<T: FixedWidthInteger>(_ value: T) {
                var n = value.littleEndian
                withUnsafeBytes(of: &n) { wave.append(contentsOf: $0) }
            }
            number(UInt32(16036))
            wave.append(Data("WAVEfmt ".utf8))
            number(UInt32(16)); number(UInt16(1)); number(UInt16(1))
            number(UInt32(8000)); number(UInt32(16000))
            number(UInt16(2)); number(UInt16(16))
            wave.append(Data("data".utf8)); number(UInt32(16000))
            wave.append(Data(count: 16000))
            let loop = try AVAudioPlayer(data: wave)
            loop.numberOfLoops = -1
            try session.setCategory(.playback, options: [.mixWithOthers])
            try session.setActive(true)
            guard loop.play() else {
                try? session.setActive(false)
                return
            }
            player = loop
            renewGeneration()
        } catch {
            Self.log("background audio unavailable: \(error)")
        }
    }

    func renewGeneration() {
        guard generationActive else { return }
        guard let player = player else {
            if UIApplication.shared.applicationState != .active { protectGeneration() }
            return
        }
        if !player.isPlaying && !player.play() { stopAudio(); return }
        deadline?.cancel()
        let stop = DispatchWorkItem { [weak self] in self?.stopAudio() }
        deadline = stop
        DispatchQueue.main.asyncAfter(deadline: .now() + 1200, execute: stop)
    }

    private func stopAudio() {
        deadline?.cancel()
        deadline = nil
        guard let player = player else { return }
        player.stop()
        self.player = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        dataDir = support.appendingPathComponent("RisuPost", isDirectory: true).appendingPathComponent("data", isDirectory: true)
        payloadZip = Bundle.main.url(forResource: "payload", withExtension: "zip")
        // Shared host lasts for the app lifetime. A phone call pauses the player;
        // resume only if the original lease has not expired.
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification,
            object: nil, queue: .main) { [weak self] note in
            guard let self = self, self.player != nil, self.generationActive,
                  UIApplication.shared.applicationState == .background,
                  let kind = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  kind == AVAudioSession.InterruptionType.ended.rawValue,
                  let flags = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt,
                  AVAudioSession.InterruptionOptions(rawValue: flags).contains(.shouldResume)
            else { return }
            try? AVAudioSession.sharedInstance().setActive(true)
            _ = self.player?.play()
        }
    }

    var port: Int? {
        if case let .ready(port) = state { return port }
        return nil
    }

    func addListener(_ listener: @escaping (State) -> Void) {
        listeners.append(listener)
    }

    private func publish(_ next: State) {
        state = next
        listeners.forEach { $0(next) }
    }

    /// Once, at launch: folders, logging, callbacks.
    func prepare() {
        guard !prepared else { return }
        prepared = true
        #if DEBUG
        // UI tests start from an empty install (RisuPostUITests).
        if ProcessInfo.processInfo.arguments.contains("-RisuPostUITestReset") {
            try? FileManager.default.removeItem(at: dataDir)
            UserDefaults.standard.removeObject(forKey: Self.portKey)
        }
        #endif
        try? FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
        risupost_ios_init(dataDir.path)
        risupost_ios_set_callbacks(nativeNotify, nativeOpenURL)
        networkMonitor.pathUpdateHandler = { path in
            if path.status == .satisfied { risupost_ios_network_available() }
        }
        networkMonitor.start(queue: DispatchQueue(label: "dev.risupost.ios.network", qos: .utility))
        Self.log("launch: app \(Self.appVersion), iOS \(UIDevice.current.systemVersion), payload \(payloadZip == nil ? "missing" : "present")")
    }

    static var appVersion: String {
        let info = Bundle.main.infoDictionary
        if let full = info?["RisuPostVersion"] as? String, !full.isEmpty, !full.hasPrefix("$(") { return full }
        return info?["CFBundleShortVersionString"] as? String ?? "0.0.0"
    }

    static func log(_ line: String) {
        risupost_ios_log(line)
    }

    /// Starts the server unless it is starting or running.
    func start() {
        switch state {
        case .starting, .ready: return
        case .stopped, .failed: break
        }
        guard let zip = payloadZip else {
            publish(.failed("앱 파일(payload.zip)이 없습니다. 앱을 다시 설치하세요."))
            return
        }
        publish(.starting)
        let token = Self.randomToken()
        let saved = UserDefaults.standard.integer(forKey: Self.portKey)
        let device = UIDevice.current.name
        let version = Self.appVersion
        let data = dataDir.path
        queue.async {
            // A server left from before (a restart) is stopped first, so the
            // new token is the one the running server checks.
            if risupost_ios_port() > 0 { _ = risupost_ios_stop(Self.stopTimeoutMs) }
            var port: Int32 = -1
            if saved > 0 && saved < 65_536 {
                port = Self.startNative(data: data, zip: zip.path, preferred: UInt16(saved), attempts: 1, token: token, device: device, version: version)
                if port <= 0 { Self.log("the saved port \(saved) is not available; picking another (the page's local storage starts over)") }
            }
            if port <= 0 {
                port = Self.startNative(data: data, zip: zip.path, preferred: Self.firstPort, attempts: Self.portAttempts, token: token, device: device, version: version)
            }
            let error = port > 0 ? "" : Self.lastError()
            DispatchQueue.main.async {
                if port > 0 {
                    UserDefaults.standard.set(Int(port), forKey: Self.portKey)
                    self.shellToken = token
                    self.publish(.ready(port: Int(port)))
                    IncomingFiles.shared.serverReady()
                } else {
                    self.publish(.failed(error.isEmpty ? "unknown error" : error))
                }
            }
        }
    }

    private static func startNative(data: String, zip: String, preferred: UInt16, attempts: UInt16, token: String, device: String, version: String) -> Int32 {
        risupost_ios_start(data, zip, preferred, attempts, token, device, version)
    }

    private static func lastError() -> String {
        var buffer = [CChar](repeating: 0, count: 2048)
        _ = risupost_ios_last_error(&buffer, buffer.count)
        return String(cString: buffer)
    }

    /// Stops and starts again (the retry button, a server that stopped answering).
    func restart() {
        if case .starting = state { return }
        idleTrim.pageReady = false
        publish(.stopped)
        start()
    }

    /// Blocking stop (app termination).
    func stopNow(timeoutMs: UInt64) {
        idleTrim.pageReady = false
        queue.sync { _ = risupost_ios_stop(timeoutMs) }
    }

    /// Actual memory pressure bypasses the idle delay and visibility check.
    func releaseMemory() {
        idleTrim.cancel()
        memoryQueue.async { risupost_ios_release_memory() }
    }

    func pageReadyChanged(_ ready: Bool) {
        idleTrim.pageReady = ready
    }

    /// Waits for any queued background flush before probing the server,
    /// so returning quickly from the background does not race flush and trigger a false restart.
    func checkHealthAfterFlush(ifCurrent: @escaping () -> Bool, _ done: @escaping (Bool) -> Void) {
        queue.async {
            let running = risupost_ios_port() > 0
            DispatchQueue.main.async { [weak self] in
                // A second app switch may have superseded this visit during a slow save.
                guard ifCurrent() else { return }
                guard let self = self, running else { done(false); return }
                self.checkHealth(done)
            }
        }
    }

    /// GET / on the server; `done(true)` when it answers (any HTTP status below 500).
    func checkHealth(_ done: @escaping (Bool) -> Void) {
        guard let port = port, let url = URL(string: "http://127.0.0.1:\(port)/") else {
            done(false)
            return
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let session = URLSession(configuration: .ephemeral)
        session.dataTask(with: request) { _, response, error in
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if error != nil || code == 0 || code >= 500 {
                Self.log("health check GET / failed: \(error?.localizedDescription ?? "HTTP \(code)")")
            }
            DispatchQueue.main.async { done(error == nil && code > 0 && code < 500) }
            session.finishTasksAndInvalidate()
        }.resume()
    }

    // MARK: background / foreground

    func enteredBackground(pageBusy: Bool) {
        risupost_ios_set_visible(false)
        flushInBackground(pageBusy: pageBusy)
        if pageBusy { holdForGeneration() }
    }

    private func flushInBackground(pageBusy: Bool) {
        let afterFlush = idleTrim.prepareForFlush(pageBusy: pageBusy)
        let app = UIApplication.shared
        var flushTask: UIBackgroundTaskIdentifier = .invalid
        flushTask = app.beginBackgroundTask(withName: "RisuPost save") {
            app.endBackgroundTask(flushTask)
            flushTask = .invalid
        }
        queue.async {
            let saved = risupost_ios_flush(Self.flushTimeoutMs)
            afterFlush?(saved)
            DispatchQueue.main.async {
                if flushTask != .invalid {
                    app.endBackgroundTask(flushTask)
                    flushTask = .invalid
                }
            }
        }
    }

    func enteredForeground() {
        risupost_ios_set_visible(true)
        idleTrim.cancel()
        stopAudio()
        endGenerationHold()
    }

    /// The page reports it is generating (shell.ts → "busy").
    func pageBusyChanged(_ busy: Bool, generating: Bool = false) {
        if busy { idleTrim.cancel() }
        generationActive = busy && generating
        if !generationActive { stopAudio() }
        else if UIApplication.shared.applicationState != .active { protectGeneration() }
        guard UIApplication.shared.applicationState == .background else { return }
        if busy { holdForGeneration() }
        else {
            flushInBackground(pageBusy: false)
            endGenerationHold()
        }
    }

    private func holdForGeneration() {
        guard generationTask == .invalid else { return }
        generationTask = UIApplication.shared.beginBackgroundTask(withName: "RisuPost reply") { [weak self] in
            // Time is up: save what arrived; the reply continues when the app is back (jobRecovery).
            Self.log("background time for the reply ran out")
            Notifications.shared.hideProgress()
            self?.queue.async { _ = risupost_ios_flush(2_000) }
            self?.endGenerationHold()
        }
        Self.log("reply in progress: asked iOS for background time (remaining \(UIApplication.shared.backgroundTimeRemaining) s)")
    }

    private func endGenerationHold() {
        guard generationTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(generationTask)
        generationTask = .invalid
    }

    private static func randomToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        if SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) != errSecSuccess {
            return (UUID().uuidString + UUID().uuidString).replacingOccurrences(of: "-", with: "").lowercased()
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}

// C callbacks from server threads (risupost_ios_set_callbacks); no captures allowed.

private func nativeNotify(_ title: UnsafePointer<CChar>?, _ body: UnsafePointer<CChar>?) {
    let t = title.map { String(cString: $0) } ?? "RisuPost"
    let b = body.map { String(cString: $0) } ?? ""
    DispatchQueue.main.async { Notifications.shared.show(title: t, body: b) }
}

private func nativeOpenURL(_ url: UnsafePointer<CChar>?) {
    guard let text = url.map({ String(cString: $0) }),
          text.hasPrefix("https://github.com/"),
          let target = URL(string: text) else { return }
    DispatchQueue.main.async { UIApplication.shared.open(target) }
}
