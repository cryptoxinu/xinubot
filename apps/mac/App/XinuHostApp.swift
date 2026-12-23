import AppKit
import DaemonHost
import ServiceManagement
import SwiftUI

@main
struct XinuHostApp: App {
  static let title = "Xinu Host"
  @NSApplicationDelegateAdaptor private var delegate: HostDelegate

  var body: some Scene {
    MenuBarExtra {
      if let model = delegate.assembly?.model {
        HostMenu(model: model, stop: delegate.stopEverything)
      }
    } label: {
      Image(systemName: delegate.assembly?.model.symbol ?? "server.rack")
        .accessibilityLabel(Self.title)
    }
    window(.setup, "Setup") { SetupWindow(model: $0) }
    window(.pairing, "Pair a Device") { PairingWindow(model: $0) }
      .windowResizability(.contentSize)
    window(.health, "Health") { HealthWindow(model: $0) }
    window(.permissions, "Permissions") { PermissionsWindow(model: $0) }
    window(.secrets, "Keys and Passwords") { SecretsWindow(model: $0) }
  }

  private func window(
    _ id: HostWindow, _ title: String, @ViewBuilder content: @escaping (HostModel) -> some View
  ) -> some Scene {
    Window(title, id: id.rawValue) {
      if let model = delegate.assembly?.model { content(model).modifier(FaultAlert(model: model)) }
    }
    .defaultLaunchBehavior(.suppressed)
    .restorationBehavior(.disabled)
  }
}

/// One sentence when something a window asked for did not work.
private struct FaultAlert: ViewModifier {
  @Bindable var model: HostModel
  func body(content: Content) -> some View {
    content.alert(
      model.fault ?? "",
      isPresented: Binding(get: { model.fault != nil }, set: { if !$0 { model.fault = nil } })
    ) {
      Button("OK") {}
    }
  }
}

@MainActor @Observable
final class HostDelegate: NSObject, NSApplicationDelegate {
  private(set) var assembly: Assembly?
  @ObservationIgnored private var work: Task<Void, Never>?
  @ObservationIgnored private var isEnding = false

  func applicationDidFinishLaunching(_ notification: Notification) {
    #if DEBUG
      // The tests run inside the app and make their own parts.
      if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil { return }
    #endif
    // Every file we make is for this account only.
    umask(0o077)
    let config = HostConfig(Bundle.main.infoDictionary ?? [:])
    let path = Bundle.main.bundleURL.path(percentEncoded: false)
    let place = path.hasSuffix("/") ? String(path.dropLast()) : path
    if let refusal = StartGate.refusal(path: place, config: config, code: SystemCodeCheck()) {
      return leave(refusal)
    }
    guard let config else { return }
    work = Task { await start(config) }
  }

  private func start(_ config: HostConfig) async {
    let isJob = ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] == config.agentLabel
    if isJob {
      await othersEnded(config)
    } else if handOver(config) {
      return NSApp.terminate(nil)
    }
    do {
      let assembly = try Assembly(config: config, outside: .init(config))
      self.assembly = assembly
      let model = assembly.model
      let center = NSWorkspace.shared.notificationCenter
      async let _: Void = {
        for await _ in center.notifications(named: NSWorkspace.didWakeNotification).map({ _ in }) {
          await model.look()
        }
      }()
      await model.run()
    } catch {
      leave("Xinu Host cannot read its Keychain. Unlock this Mac and open it again.")
    }
  }

  /// Opened by hand: launchd runs the app, so that it comes back after a fall and at login. True when it took over.
  /// After a Stop, and until the owner allows the login item, this copy goes on by itself.
  private func handOver(_ config: HostConfig) -> Bool {
    if RunFolder(data: HostConfig.dataFolder).isStopped { return false }
    let agent = SMAppService.agent(plistName: HostConfig.agentFile)
    if agent.status == .notRegistered || agent.status == .notFound { try? agent.register() }
    guard agent.status == .enabled else { return false }
    return SystemLaunchd().begin(config.agentLabel)
  }

  /// The copy that handed over ends within moments. Two would start two daemons.
  private func othersEnded(_ config: HostConfig) async {
    for _ in 0..<50 {
      let all = NSRunningApplication.runningApplications(withBundleIdentifier: config.hostId)
      if all.allSatisfy({ $0.processIdentifier == getpid() }) { return }
      try? await Task.sleep(for: .milliseconds(200))
    }
    // The other one goes on, and an end without a fault is not started again.
    exit(0)
  }

  private func leave(_ sentence: String) {
    let alert = NSAlert()
    alert.messageText = XinuHostApp.title
    alert.informativeText = sentence
    NSApp.activate()
    alert.runModal()
    // Without a fault, so that launchd does not start it again.
    exit(0)
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let core = assembly?.model.core, !isEnding else { return .terminateNow }
    isEnding = true
    Task {
      await core.end()
      sender.reply(toApplicationShouldTerminate: true)
    }
    return .terminateLater
  }

  func stopEverything() {
    let alert = NSAlert()
    alert.messageText = "Stop everything?"
    alert.informativeText =
      "Xinu Bot, its browser and its jobs end now, and nothing starts at login until you start it here."
    alert.addButton(withTitle: "Stop")
    alert.addButton(withTitle: "Cancel")
    NSApp.activate()
    guard alert.runModal() == .alertFirstButtonReturn else { return }
    Task {
      // An orderly end first. The tool then ends what is left, this app too.
      await assembly?.model.core.supervisor.stop()
      let tool = Process()
      tool.executableURL = Bundle.main.bundleURL.appending(path: "Contents/MacOS/xinu-stop")
      do { try tool.run() } catch {
        assembly?.model.fault = "The Stop command could not be started."
      }
    }
  }
}
