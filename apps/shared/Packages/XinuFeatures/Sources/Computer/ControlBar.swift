import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// Under the picture while the owner has the computer: the keyboard of a phone, a word for the bot, and the way back.
struct ControlBar: View {
  @Bindable var model: ComputerModel
  let bot: BotFace
  @Binding var typed: TypedWords
  let stop: () -> Void
  @State private var isTyping = false
  @FocusState private var focus: Field?

  private enum Field { case page, secret, note }

  private var isSecret: Bool { model.picture?.meta.secureFocus == true }

  var body: some View {
    VStack(spacing: Space.m) {
      if model.control?.recording == true { recording }
      if isTyping {
        KeyRow { model.act(InputMapper.press($0)) }
        field
      } else {
        if let line {
          Text(verbatim: line).font(Letters.second).foregroundStyle(Tint.text2)
            .multilineTextAlignment(.center)
            .accessibilityIdentifier("computer.in_control")
        }
        if model.isWhole {
          TextField("Note for the bot (optional)", text: $model.note, axis: .vertical)
            .lineLimit(1...3).font(Letters.message).entryLook().focused($focus, equals: .note)
            .accessibilityIdentifier("computer.note")
        }
      }
      buttons
    }
    .frame(maxWidth: Size.macCard)
    .padding(.horizontal, Space.l).padding(.vertical, Space.m)
    .onChange(of: typed.words) { _, words in model.act(typed.events(to: words)) }
    // Another field of the page there has the focus, and what was typed belongs to the old one.
    .onChange(of: isSecret) {
      typed.begin()
      if isTyping { focus = isSecret ? .secret : .page }
    }
    .onDisappear { typed.begin() }
  }

  /// The head of the Mac's window says already who is in control.
  private var line: String? {
    if model.wasRefused { return "That is not possible there." }
    if model.isWhole {
      return Compat.isPhone ? "You’re in control. Pinch to see the whole screen." : nil
    }
    let site = model.control?.challenge?.name ?? ComputerWords.site(model.picture?.meta.origin)
    return model.scope == .challenge
      ? "Solve the check\(site.map { " of \($0)" } ?? ""). Then \(bot.name) goes on."
      : "You can use this page\(site.map { " of \($0)" } ?? "")."
  }

  @ViewBuilder private var field: some View {
    Group {
      if isSecret {
        SecureField("Password", text: $typed.words).secretEntry().focused($focus, equals: .secret)
      } else {
        TextField("Type there", text: $typed.words).plainEntry().focused($focus, equals: .page)
      }
    }
    .font(Letters.message).entryLook()
    // Not by the button that opens it: a field that is not there yet cannot take the keyboard.
    .onAppear { focus = isSecret ? .secret : .page }
    .onSubmit {
      model.act(InputMapper.press("Enter"))
      typed.begin()
      focus = isSecret ? .secret : .page
    }
    .accessibilityIdentifier("computer.type")
  }

  private var buttons: some View {
    HStack(spacing: Space.ten) {
      if Compat.isPhone {
        RoundButton(
          isTyping ? "Close the keyboard" : "Keyboard",
          isTyping ? "keyboard.chevron.compact.down" : "keyboard", id: "computer.keyboard"
        ) {
          isTyping.toggle()
          typed.begin()
          if !isTyping { focus = nil }
        }
      }
      if model.isWhole {
        Pill(size: .large, id: "computer.hand_back") {
          focus = nil
          isTyping = false
          model.handBack()
        } words: {
          if model.isGivingBack { ProgressView() } else { Text("Hand back") }
        }
        .disabled(model.isGivingBack || model.line != .open)
      } else {
        Spacer(minLength: 0)
      }
      if model.status?.work != nil {
        WordButton("Stop", .danger, id: "computer.stop", action: stop).padding(.horizontal, Space.s)
      }
    }
  }

  private var recording: some View {
    HStack(spacing: Space.m) {
      Label("Recording steps", systemImage: "record.circle").font(Letters.second.medium)
        .foregroundStyle(Tint.ink)
      WordButton("Stop", .ink, id: "computer.record_stop") { model.stopRecording() }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("computer.recording")
  }
}

/// What stands in the field for typing. The computer gets what changed, and nothing when the field is emptied for the
/// next place.
struct TypedWords: Equatable {
  var words = ""
  private var sent = ""

  mutating func events(to words: String) -> [InputEvent] {
    defer { sent = words }
    return TypedDiff.events(from: sent, to: words)
  }

  mutating func begin() { (words, sent) = ("", "") }
}

/// The keys that the keyboard of a phone does not have.
private struct KeyRow: View {
  let press: (String) -> Void

  private static let keys: [(code: String, name: LocalizedStringKey, symbol: String)] = [
    ("Tab", "Tab", "arrow.right.to.line"), ("Escape", "Escape", "escape"),
    ("Enter", "Return", "return"), ("Backspace", "Delete", "delete.left"),
    ("ArrowLeft", "Left", "arrow.left"), ("ArrowRight", "Right", "arrow.right"),
    ("ArrowUp", "Up", "arrow.up"), ("ArrowDown", "Down", "arrow.down"),
    ("BrowserBack", "Back", "chevron.left"),
  ]

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: Space.tight) {
        ForEach(Self.keys, id: \.code) { key in
          Pill(.pale, id: "computer.key.\(key.code)") {
            press(key.code)
          } words: {
            Label(key.name, systemImage: key.symbol).labelStyle(.iconOnly)
          }
        }
      }
    }
    .scrollIndicators(.hidden)
  }
}
