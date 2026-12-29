import Look
import SwiftUI
import XinuCompat
import XinuSync

/// Six digits or more. No picture of the screen has them, and the system neither keeps nor offers them.
struct PinField: View {
  let name: LocalizedStringKey
  @Binding var text: String
  let id: String
  var send: () -> Void = {}

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(name).font(Letters.small).foregroundStyle(Tint.text2).accessibilityHidden(true)
      SecureField(text: $text, prompt: nil) { Text(name) }
        .pinEntry().entryLook().onSubmit(send).accessibilityIdentifier(id)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// Asks for the PIN in the place of a face or a finger, in the middle of what the owner was doing.
struct PinSheet: View {
  let question: PinQuestion
  var now: @Sendable () -> Date = { Date() }
  @State private var pin = ""
  @FocusState private var isTyping: Bool
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    AskSheet {
      Avatar(.app, state: .waiting, size: Size.Avatar.sheet)
      Text("Your PIN").titleLetters().accessibilityAddTraits(.isHeader)
      Say("It opens Xinu Bot when \(LockWords.look) does not.", font: Letters.second)
      PinField(name: "PIN", text: $pin, id: "pin.field", send: send).focused($isTyping)
      if let problem {
        Say(problem, font: Letters.second, colour: Tint.danger)
          .accessibilityIdentifier("pin.problem")
      }
    } buttons: {
      Pill("Open", size: .large, id: "pin.open", action: send)
        .disabled(pin.isEmpty || question.isChecking || isOver)
      WordButton("Not now", .ink, id: "pin.close") { question.putAway() }
        .frame(minHeight: Size.touch)
    }
    .onAppear { isTyping = true }
    .onDisappear { question.putAway() }
    .onChange(of: scenePhase) { if scenePhase == .background { pin = "" } }
    .onChange(of: problem) { _, words in
      if let words { AccessibilityNotification.Announcement(words).post() }
    }
    .onEscape { question.putAway() }
    .leftOutOfCaptures()
    .accessibilityElement(children: .contain).accessibilityIdentifier("pin")
  }

  private var problem: String? { question.last.flatMap { LockWords.problem($0, now: now()) } }
  private var isOver: Bool { question.last == .rests }

  private func send() {
    guard !pin.isEmpty, !question.isChecking, !isOver else { return }
    let typed = pin
    pin = ""
    Task { await question.type(typed) }
  }
}

/// Over the screen on which the owner did something that needs the open app, and over no other.
public struct PinLayer: ViewModifier {
  private let presenter: PinPresenter

  public init(_ presenter: PinPresenter) { self.presenter = presenter }

  public func body(content: Content) -> some View {
    content
      .onAppear { presenter.appear() }
      .onDisappear { presenter.disappear() }
      .sheet(item: question) { PinSheet(question: $0).sheetLook() }
  }

  private var question: Binding<PinQuestion?> {
    Binding(
      get: { presenter.question },
      set: { if $0 == nil { presenter.question?.putAway() } })
  }
}
