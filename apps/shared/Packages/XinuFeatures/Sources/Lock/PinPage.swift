import Foundation
import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Set the PIN, change it, or take it away. Whoever has forgotten it uses their face or the recovery key.
enum PinSurface: Surface {
  static let id = "app_pin"
  static let opensAsPage = true
  static var page: SurfaceRoute { SurfaceRoute(surface: id) }

  @ViewBuilder static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    if let workspace = context.stage.host as? Workspace {
      PinPage(model: PinModel(workspace))
    }
  }
}

@MainActor @Observable
final class PinModel {
  /// How the owner shows that they may change it.
  enum Way: Hashable { case look, old, recoveryKey }

  let workspace: Workspace
  private(set) var hasPin: Bool
  var way: Way { didSet { if way != oldValue { problem = nil } } }
  var old = ""
  var key = ""
  var new = ""
  var again = ""
  private(set) var problem: String?
  private(set) var isBusy = false
  /// What came of it, until the next change.
  private(set) var done: String?

  static let fewest = 6

  init(_ workspace: Workspace) {
    self.workspace = workspace
    let hasPin = workspace.lock?.known?.hasPin == true
    self.hasPin = hasPin
    way = workspace.canApprove ? .look : hasPin ? .old : .recoveryKey
  }

  /// A device that signs nothing can still use what the owner knows by heart or has on paper.
  var ways: [Way] {
    (workspace.canApprove ? [.look] : []) + (hasPin ? [.old] : []) + [.recoveryKey]
  }

  var canTurnOff: Bool { hasPin && isReady }
  var canSave: Bool { isReady && !new.isEmpty && !again.isEmpty }

  private var isReady: Bool {
    guard !isBusy, workspace.link.isLive else { return false }
    return switch way {
    case .look: workspace.canApprove
    case .old: !old.isEmpty
    case .recoveryKey: !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
  }

  func save() async {
    guard canSave else { return }
    guard new == again else {
      problem = "The two PINs are not the same."
      return
    }
    guard new.count >= Self.fewest, new.allSatisfy({ $0.isASCII && $0.isNumber }) else {
      problem = "A PIN has at least \(Self.fewest) digits, and nothing but digits."
      return
    }
    await change(to: new)
  }

  func turnOff() async { if canTurnOff { await change(to: nil) } }

  private func change(to pin: String?) async {
    isBusy = true
    defer { isBusy = false }
    (problem, done) = (nil, nil)
    let proof: PinProof =
      switch way {
      case .look: .face
      case .old: .old(old)
      case .recoveryKey: .recoveryKey(key.trimmingCharacters(in: .whitespacesAndNewlines))
      }
    do {
      let said = try await workspace.setPin(
        pin, by: proof, reason: pin == nil ? "Take your PIN away" : "Set your PIN")
      if let words = LockWords.problem(said, now: workspace.now()) {
        problem = words
        old = ""
        return
      }
      hasPin = said.state == .set
      done = hasPin ? "Your new PIN works from now on." : "There is no PIN any more."
      way = workspace.canApprove ? .look : way
      forget()
    } catch WorkspaceError.notSigned {
      // A closed Face ID changes nothing, and what was typed is still there.
    } catch { problem = LockWords.problem(error) }
  }

  func forget() { (old, key, new, again) = ("", "", "", "") }
}

struct PinPage: View {
  @State private var model: PinModel
  @Environment(\.scenePhase) private var scenePhase

  init(model: PinModel) { _model = State(initialValue: model) }

  var body: some View {
    SidePage("PIN", id: "pin_page") {
      VStack(alignment: .leading, spacing: 0) {
        Hero(
          .app, state: model.done == nil ? .idle : .done,
          title: Text(model.hasPin ? "Your PIN is set" : "No PIN yet"),
          line: Text(
            "It opens Xinu Bot when \(LockWords.look) does not. Only your Mac knows it. It cannot sign: what needs your signature still asks for \(LockWords.look)."
          ))
        if let done = model.done { line(done, Tint.text2, id: "pin_page.done") }
        if model.ways.count > 1 {
          GroupLabel("Show that it is you")
          ForEach(model.ways, id: \.self) { way in
            AnswerRow(Text(verbatim: title(way)), isPicked: way == model.way, id: "pin_page.\(way)")
            { model.way = way }
          }
          .padding(.horizontal, Space.page)
        }
        fields.padding(.horizontal, Space.page).padding(.top, Space.l)
        if let problem = model.problem { line(problem, Tint.danger, id: "pin_page.problem") }
      }
      .disabled(model.isBusy)
    } buttons: {
      Pill(model.hasPin ? "Change the PIN" : "Set the PIN", size: .large, id: "pin_page.save") {
        Task { await model.save() }
      }
      .disabled(!model.canSave)
      if model.hasPin {
        WordButton("Take the PIN away", .danger, id: "pin_page.off") {
          Task { await model.turnOff() }
        }
        .frame(minHeight: Size.touch).disabled(!model.canTurnOff)
      }
    }
    .onChange(of: scenePhase) { if scenePhase == .background { model.forget() } }
    .onChange(of: model.problem) { _, words in
      if let words { AccessibilityNotification.Announcement(words).post() }
    }
    .leftOutOfCaptures()
  }

  private var fields: some View {
    VStack(spacing: Space.m) {
      switch model.way {
      case .look: EmptyView()
      case .old: PinField(name: "The PIN you have now", text: $model.old, id: "pin_page.old")
      case .recoveryKey:
        VStack(alignment: .leading, spacing: Space.xs) {
          Text("Your recovery key").font(Letters.small).foregroundStyle(Tint.text2)
            .accessibilityHidden(true)
          SecureField(text: $model.key, prompt: nil) { Text("Your recovery key") }
            .secretEntry().entryLook().accessibilityIdentifier("pin_page.key")
        }
      }
      PinField(name: "New PIN, 6 digits or more", text: $model.new, id: "pin_page.new")
      PinField(name: "The new PIN once more", text: $model.again, id: "pin_page.again")
    }
  }

  private func title(_ way: PinModel.Way) -> String {
    switch way {
    case .look: Compat.isPhone ? "With my face or finger" : "With Touch ID"
    case .old: "With the PIN I have now"
    case .recoveryKey: "I forgot it. Use my recovery key"
    }
  }

  private func line(_ words: String, _ tint: Color, id: String) -> some View {
    Text(verbatim: words).font(Letters.second).foregroundStyle(tint)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page).padding(.top, Space.m).accessibilityIdentifier(id)
  }
}
