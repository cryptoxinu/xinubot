import AppKit
import HelperCore
import LocalAuthentication
import SwiftUI

/// The questions of the helper: a window for a new device, and then Touch ID, Apple Watch or the account password.
@MainActor
final class OwnerWindow: OwnerPrompts {
  nonisolated init() {}

  nonisolated func confirm(_ question: OwnerQuestion) async throws -> Bool {
    if let device = NewDevice(question) {
      guard try await ask(device) else { return false }
    }
    return try await Self.authenticate(question.reason)
  }

  private func ask(_ device: NewDevice) async throws -> Bool {
    let panel = AskPanel(
      contentRect: .zero, styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let (answers, sink) = AsyncStream.makeStream(of: Bool.self)
    panel.closed = { sink.finish() }
    panel.contentView = NSHostingView(
      rootView: NewDeviceView(device: device) { yes in
        sink.yield(yes)
        sink.finish()
      })
    panel.title = device.title
    // It shows digits that only the owner at the Mac should see.
    panel.sharingType = .none
    panel.level = .modalPanel
    panel.isReleasedWhenClosed = false
    panel.setContentSize(panel.contentView?.fittingSize ?? .zero)
    panel.center()
    NSApp.activate()
    panel.makeKeyAndOrderFront(nil)
    defer { panel.close() }
    for await yes in answers { return yes }
    try Task.checkCancellation()
    return false
  }

  /// False when the owner cancelled or failed; the reason does not matter to the caller.
  private nonisolated static func authenticate(_ reason: String) async throws -> Bool {
    // It may be ended from any thread.
    nonisolated(unsafe) let context = LAContext()
    return try await withTaskCancellationHandler {
      do {
        return try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
      } catch {
        try Task.checkCancellation()
        return false
      }
    } onCancel: {
      context.invalidate()
    }
  }

  /// Says when it was closed, which counts as a no.
  private final class AskPanel: NSPanel {
    var closed: () -> Void = {}
    override func close() {
      super.close()
      closed()
    }
  }
}

extension OwnerQuestion {
  private static func day(_ at: Date) -> String {
    at.formatted(date: .abbreviated, time: .shortened)
  }
  /// It follows "Xinu Host is trying to" in the sheet of macOS.
  var reason: String {
    switch self {
    case .pair(let name, _, _, _), .offer(let name, _, _): "pair \(name)"
    case .resume: "resume Xinu Bot"
    case .start: "start Xinu Bot again"
    case .administrators(let names): "remember who may administer this Mac: \(listed(names))"
    case .restore(let at): "replace this Mac's Xinu Bot with the backup of \(Self.day(at))"
    case .restoreWithout(let files, let at):
      "bring back the backup of \(Self.day(at)) without \(files == 1 ? "1 file" : "\(files) files")"
    case .giveUpRestore: "stop the restore and go back to what was on this Mac before"
    case .backUp(let folder, let newKey):
      newKey
        ? "back up to “\(folder)” and show a new recovery key"
        : "back up to “\(folder)” from now on"
    case .stopBackups: "turn the backups off"
    case .deleteAside(let at):
      "delete what was put aside on this Mac by the restore of \(Self.day(at))"
    case .acceptRestore: "note that you have read what the restore changed"
    case .keepBackup(let at): "keep the backup of \(Self.day(at))"
    case .deleteBackup(let at): "delete the backup of \(Self.day(at))"
    case .makeMac: "make a Mac for the bot"
    case .resetMac: "set the bot's Mac back to how it was when it was made"
    case .rewindMac: "set the bot's Mac back to before it last ran code of others"
    case .deleteMac: "delete the bot's Mac with everything in it"
    case .switchOn(let namespace): "turn on \(namespaceTitle(namespace))"
    }
  }
}

struct NewDevice {
  let title: String
  let name: String
  let kind: String
  let digits: String

  init?(_ question: OwnerQuestion) {
    switch question {
    case .pair(let name, let kind, let digits, let canApprove):
      title = "Pair a Device"
      self.name = name
      self.kind =
        switch kind {
        case "phone" where canApprove: "iPhone. It may approve what Xinu Bot does."
        case "phone": "iPhone. It cannot approve anything, as it brought no key for that."
        case "cli": "Command line. It cannot approve anything."
        case "node": "Another Mac that Xinu Bot may use. It cannot approve anything."
        default: kind
        }
      self.digits = digits
    case .offer(let name, let digits, _):
      title = "Pair the App on This Mac"
      self.name = name
      kind = "Mac app. It cannot approve anything yet."
      self.digits = digits
    default: return nil
    }
  }

  var spacedDigits: String { "\(digits.prefix(3)) \(digits.suffix(3))" }
}

struct NewDeviceView: View {
  let device: NewDevice
  let answer: (Bool) -> Void

  var body: some View {
    VStack(spacing: 16) {
      VStack(spacing: 4) {
        Text(device.name).font(.title2.bold()).lineLimit(2).multilineTextAlignment(.center)
        Text(device.kind).foregroundStyle(.secondary).multilineTextAlignment(.center)
      }
      Text(device.spacedDigits)
        .font(.system(size: 40, weight: .semibold, design: .rounded).monospacedDigit())
        .accessibilityLabel(device.digits.map(String.init).joined(separator: " "))
      Text("Confirm only if the new device shows the same six digits.")
        .multilineTextAlignment(.center)
      HStack {
        Button("Decline", role: .cancel) { answer(false) }.keyboardShortcut(.cancelAction)
        // Not the default button: a stray press of Return pairs nothing.
        Button("They Match, Confirm") { answer(true) }
      }
      .controlSize(.large)
    }
    .padding(24)
    .frame(width: 380)
  }
}
