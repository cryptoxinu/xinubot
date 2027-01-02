import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSigning
import XinuSync

/// The recovery key of a bot that lies with somebody else (R-252). This device makes it and shows it once. Only what
/// follows from it goes to the computer, and nothing of it stays here.
@MainActor @Observable
final class RecoveryModel {
  enum Step: Equatable {
    case start
    /// It stands on the page, to be written down.
    case shown
    /// Some of its groups are asked for again.
    case asked([Int])
    case kept
  }

  private(set) var step: Step = .start
  private(set) var key: RecoveryKey?
  var answers = Array(repeating: "", count: RecoveryModel.asks)
  private(set) var problem: String?
  private(set) var isBusy = false
  private static let asks = 3

  @ObservationIgnored private let hand: @MainActor (KeyBundle) async throws -> Void

  /// `hand`: gives what follows from the key to the computer.
  init(hand: @escaping @MainActor (KeyBundle) async throws -> Void) { self.hand = hand }

  func make() {
    (key, problem) = (RecoveryKey.make(), nil)
    step = .shown
  }

  func isWritten() {
    guard step == .shown else { return }
    answers = Array(repeating: "", count: Self.asks)
    step = .asked((0..<RecoveryKey.groupCount).shuffled().prefix(Self.asks).sorted())
  }

  func showAgain() {
    guard case .asked = step else { return }
    problem = nil
    step = .shown
  }

  var isAnswered: Bool { answers.allSatisfy { RecoveryKey.plain($0).count == 4 } }

  func check() async {
    guard case .asked(let groups) = step, let key, !isBusy else { return }
    guard zip(groups, answers).allSatisfy({ key.groups[$0] == RecoveryKey.plain($1) }) else {
      problem = "That is not what stood there. Look at your paper once more."
      return
    }
    isBusy = true
    defer { isBusy = false }
    problem = nil
    do {
      try await hand(key.derive())
      forget()
      step = .kept
    } catch { problem = Words.problem(error) }
  }

  /// The page is gone. A key that was not handed over yet opens nothing.
  func forget() {
    key = nil
    answers = Array(repeating: "", count: Self.asks)
    if step != .kept { step = .start }
  }
}

struct RecoveryPage: View {
  let host: String
  @State private var model: RecoveryModel

  init(host: String, workspace: Workspace) {
    self.host = host
    _model = State(
      initialValue: RecoveryModel { [workspace] in try await workspace.keep(working: $0) })
  }

  var body: some View {
    SidePage("Recovery key", id: "recovery", isSheet: true) {
      VStack(alignment: .leading, spacing: Space.xl) { step }
        .frame(maxWidth: Size.column, alignment: .leading).frame(maxWidth: .infinity)
        .padding(.horizontal, Space.page).padding(.top, Space.l)
    } buttons: {
      if let problem = model.problem {
        FootLine(Text(verbatim: problem), isDanger: true, id: "recovery.problem") {}
      }
      buttons
    }
    .leftOutOfCaptures()
    .onDisappear { model.forget() }
  }

  @ViewBuilder private var step: some View {
    switch model.step {
    case .start:
      Hero(
        .app, state: .needs, title: Text("A key that only you have"),
        line: Text(
          verbatim:
            "It opens your backups, and it lets you back in if you lose this \(Compat.deviceWord). Neither \(host) nor anybody else can make it again. Have paper and a pen ready. If you have a copy from before, bring that back first: it comes with the key that you have."
        ))
    case .shown:
      if let key = model.key {
        Text("Write this down").titleLetters().foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
        groups(key)
        Text("It is shown once and kept nowhere. A photo of it can end up with others.")
          .font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
    case .asked(let asked):
      Text("Now from your paper").titleLetters().foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      ForEach(Array(asked.enumerated()), id: \.element) { index, group in
        VStack(alignment: .leading, spacing: Space.xs) {
          Text("Group \(group + 1)").font(Letters.second).foregroundStyle(Tint.text2)
          KeyLine(
            label: "Group \(group + 1)", text: $model.answers[index],
            id: "recovery.group.\(index)")
        }
      }
    case .kept:
      Hero(
        .app, state: .done, title: Text("Your backups can begin"),
        line: Text(
          "Keep the paper where you find it again, and not beside this \(Compat.deviceWord)."))
    }
  }

  /// Read out letter by letter, a group at a time.
  private func groups(_ key: RecoveryKey) -> some View {
    LazyVGrid(
      columns: [GridItem(.adaptive(minimum: Size.Avatar.page), alignment: .leading)],
      alignment: .leading, spacing: Space.m
    ) {
      ForEach(Array(key.groups.enumerated()), id: \.offset) { index, group in
        VStack(alignment: .leading, spacing: 0) {
          Text(verbatim: "\(index + 1)").font(Letters.small).foregroundStyle(Tint.text2)
          Text(verbatim: group).font(Letters.address).foregroundStyle(Tint.ink)
            .speechSpellsOutCharacters().lineLimit(1)
        }
        .accessibilityElement(children: .combine)
      }
    }
    .padding(Space.l).ground(.card).privacySensitive()
    .accessibilityElement(children: .contain).accessibilityIdentifier("recovery.key")
  }

  @ViewBuilder private var buttons: some View {
    switch model.step {
    case .start: Pill("Make my key", size: .large, id: "recovery.make") { model.make() }
    case .shown:
      Pill("I have it on paper", size: .large, id: "recovery.written") { model.isWritten() }
    case .asked:
      Pill(model.isBusy ? "One moment" : "Check it", size: .large, id: "recovery.check") {
        Task { await model.check() }
      }
      .disabled(model.isBusy || !model.isAnswered)
      WordButton("Show it again", .ink, id: "recovery.again") { model.showAgain() }
        .frame(minHeight: Size.touch)
    case .kept: EmptyView()
    }
  }
}

/// A field for a part of the key, or for all of it. Nothing learns from it and nothing mends it.
struct KeyLine: View {
  let label: String
  @Binding var text: String
  let id: String

  var body: some View {
    TextField(label, text: $text, axis: .vertical)
      .labelsHidden().textFieldStyle(.plain).font(Letters.address)
      .autocorrectionDisabled().writingToolsBehavior(.disabled).privacySensitive()
      .padding(.horizontal, Space.l).padding(.vertical, Space.m).ground(.card)
      .accessibilityLabel(Text(verbatim: label)).accessibilityIdentifier(id)
  }
}

/// While a new device joins a bot that has an owner: the key shows that this is them.
struct RecoveryQuestion: View {
  let fault: Pairing.RecoveryFault?
  let prove: (String) -> Void
  @State private var typed = ""

  var body: some View {
    Steps {
      Hero(
        .app, state: .needs, title: Text("Your recovery key"),
        line: Text(
          "This bot has an owner already. The key on your paper shows that it is you. Every device from before is removed then."
        ))
      KeyLine(label: "Recovery key, 14 groups of four", text: $typed, id: "pairing.recovery.key")
      if let fault {
        Text(Self.words(fault)).font(Letters.second).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("pairing.recovery.fault")
      }
    } buttons: {
      Pill("Go on", size: .large, id: "pairing.recovery.prove") { prove(typed) }
        .disabled(RecoveryKey.plain(typed).count < RecoveryKey.groupCount * 4)
    }
    .leftOutOfCaptures()
  }

  static func words(_ fault: Pairing.RecoveryFault) -> LocalizedStringKey {
    switch fault {
    case .typing: "One of the letters is not right. Compare it with your paper."
    case .other: "That is a recovery key, and not the one of this bot."
    }
  }
}
