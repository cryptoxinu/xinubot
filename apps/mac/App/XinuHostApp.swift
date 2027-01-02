import AppKit
import Backup
import DaemonHost
import HelperCore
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
      } else {
        Text(delegate.held?.sentence ?? "Xinu Host is starting.")
        Button("Quit Xinu Host") { NSApp.terminate(nil) }
      }
    } label: {
      Image(systemName: delegate.assembly?.model.symbol ?? "circle.dotted")
        .accessibilityLabel(Self.title)
        .accessibilityValue(delegate.assembly?.model.headline ?? "Starting")
    }
    window(.setup, "Setup") { SetupWindow(model: $0) }
    window(.pairing, "Pair a Device") { PairingWindow(model: $0) }
      .windowResizability(.contentSize)
    window(.health, "Health") { HealthWindow(model: $0) }
    window(.backup, "Backup") { BackupWindow(model: $0.backup) }
    window(.export, "Open an Export") { ExportWindow(flow: $0.exports) }
    Window("Permissions", id: HostWindow.permissions.rawValue) {
      if let assembly = delegate.assembly {
        PermissionsWindow(
          model: assembly.model, guide: assembly.guide, stop: delegate.stopEverything)
      }
    }
    // It comes back by itself after the new start that it offered.
    .defaultLaunchBehavior(HostConfig.guideMemory.isBack(Date()) ? .presented : .suppressed)
    .restorationBehavior(.disabled)
    window(.secrets, "Keys and Passwords") { SecretsWindow(model: $0) }
    window(.mac, "The Bot’s Mac") { OwnMacWindow(model: $0.mac) }
    others
  }

  /// A body has room for ten.
  @SceneBuilder private var others: some Scene {
    window(.print, "If Something Is Lost") { PrintWindow(model: $0) }
    window(.helper, "Help Another Mac’s Bots") { model in
      if let helper = model.helper { HelperWindow(desk: helper) }
    }
    .windowResizability(.contentSize)
  }

  private func window(
    _ id: HostWindow, _ title: String, @ViewBuilder content: @escaping (HostModel) -> some View
  ) -> some Scene {
    Window(title, id: id.rawValue) {
      if let model = delegate.assembly?.model { content(model) }
    }
    .defaultLaunchBehavior(.suppressed)
    .restorationBehavior(.disabled)
  }
}

@MainActor @Observable
final class HostDelegate: NSObject, NSApplicationDelegate {
  private(set) var assembly: Assembly?
  /// Why the app has not begun yet.
  private(set) var held: StartHold?
  @ObservationIgnored private var work: Task<Void, Never>?
  @ObservationIgnored private var isEnding = false
  /// From the question "Stop everything?" until the owner said no or the Stop is over.
  @ObservationIgnored private var isAskingStop = false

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
    } else if await handOver(config) {
      return NSApp.terminate(nil)
    }
    guard let assembly = await assemble(config) else { return }
    self.assembly = assembly
    let model = assembly.model
    model.tell = { [weak self] in self?.show($0) }
    model.leaveForNewStart = { [weak self, weak model] in
      // An end that looks like a fall, so that launchd starts the app again.
      await model?.startAnew(
        {
          await self?.stopAnswered()
          await model?.helper?.runs(false)
        }, { exit(1) })
    }
    let center = NSWorkspace.shared.notificationCenter
    async let _: Void = assembly.builds.judge()
    async let _: Void = {
      for await _ in center.notifications(named: NSWorkspace.didWakeNotification).map({ _ in }) {
        await model.woke()
      }
    }()
    await model.run()
  }

  /// Before the first unlock of the Mac the Keychain cannot be read, and the data volume opens a little later than the
  /// session may begin, so it is tried again. Nothing starts without the
  /// state, and never with an empty one in its place.
  private func assemble(_ config: HostConfig) async -> Assembly? {
    while !Task.isCancelled {
      do {
        if let volume = ThisMac(dataFolder: DataRoot.folder).closedVolume {
          throw StartHold.NoVolume(state: volume)
        }
        let assembly = try Assembly(config: config, outside: .init(config))
        held = nil
        return assembly
      } catch {
        let hold = StartHold(error)
        // A window that wants an answer would hold up the start once it is repaired. The menu says these.
        if held != hold && !hold.isQuiet { show(hold.sentence) }
        held = hold
        guard hold != .damaged else { return nil }
        try? await Task.sleep(for: .seconds(5))
      }
    }
    return nil
  }

  /// Opened by hand: launchd runs the app, so that it comes back after a fall and at login. True when it took over.
  /// After a Stop, and until the owner allows the login item, this copy goes on by itself.
  private func handOver(_ config: HostConfig) async -> Bool {
    if RunFolder(data: DataRoot.folder).isStopped { return false }
    // Its job was written by the operator's command, and there is no other.
    if HostConfig.isHostedCopy { return await SystemLaunchd().begin(config.agentLabel) }
    let agent = SMAppService.agent(plistName: HostConfig.agentFile)
    if agent.status == .notRegistered || agent.status == .notFound { try? agent.register() }
    guard agent.status == .enabled else { return false }
    return await SystemLaunchd().begin(config.agentLabel)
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

  /// Belongs to no window, as the menu can ask for something while none is open.
  private func show(_ sentence: String) {
    let alert = NSAlert()
    alert.messageText = XinuHostApp.title
    alert.informativeText = sentence
    NSApp.activate()
    alert.runModal()
  }

  private func leave(_ sentence: String) {
    show(sentence)
    // Without a fault, so that launchd does not start it again.
    exit(0)
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let core = assembly?.model.core, !isEnding else { return .terminateNow }
    isEnding = true
    // Nobody judges this build any more. What it asks from now on would say that it is still there.
    work?.cancel()
    let (builds, helper) = (assembly?.builds, assembly?.model.helper)
    Task {
      await helper?.runs(false)
      await core.end()
      await builds?.rests()
      sender.reply(toApplicationShouldTerminate: true)
    }
    return .terminateLater
  }

  private func stopAnswered() async {
    while isAskingStop { try? await Task.sleep(for: .milliseconds(100)) }
  }

  func stopEverything() {
    guard !isAskingStop else { return }
    isAskingStop = true
    let alert = NSAlert()
    alert.messageText = "Stop everything?"
    alert.informativeText =
      "Xinu Bot, its browser and its jobs end now, and nothing starts at login until you start it here."
    alert.addButton(withTitle: "Stop")
    alert.addButton(withTitle: "Cancel")
    NSApp.activate()
    guard alert.runModal() == .alertFirstButtonReturn else {
      isAskingStop = false
      return
    }
    let tool = Bundle.main.bundleURL.appending(path: "Contents/MacOS/xinu-stop")
    Task {
      await assembly?.model.stopEverything { try StopProcess(tool) }
      isAskingStop = false
    }
  }
}
