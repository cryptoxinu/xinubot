import SwiftUI
import XinuCompat

/// One step of a task, and what it takes out of the vault.
public struct NoteStep: Sendable, Equatable, ExpressibleByStringLiteral {
  public let words: String
  public let fromVault: String?

  public init(_ words: String, fromVault: String? = nil) {
    self.words = words
    self.fromVault = fromVault
  }

  public init(stringLiteral words: String) { self.init(words) }
}

/// A task in the owner's words: how it begins, its steps with their numbers, and the line that came last.
public struct NoteText: View {
  private let opening: String
  private let steps: [NoteStep]
  private let added: (words: String, day: String)?

  public init(opening: String, steps: [NoteStep], added: (words: String, day: String)?) {
    self.opening = opening
    self.steps = steps
    self.added = added
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: Space.paragraph) {
      Text(verbatim: opening)
      ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
        HStack(alignment: .firstTextBaseline, spacing: 0) {
          Text(verbatim: "\(index + 1).").foregroundStyle(Tint.text2)
            .frame(width: Self.number, alignment: .leading)
          VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: step.words)
            if let name = step.fromVault { chip(name) }
          }
        }
        .accessibilityElement(children: .combine)
        // Words alone are text by themselves. With the chip among them they are not.
        .accessibilityAddTraits(step.fromVault == nil ? [] : .words)
      }
      if let added {
        HStack(alignment: .firstTextBaseline, spacing: Space.ten) {
          Text(verbatim: added.words).frame(maxWidth: .infinity, alignment: .leading)
          Text(verbatim: added.day).font(Letters.second).foregroundStyle(Tint.text2)
        }
        .padding(.horizontal, Space.card).padding(.vertical, Space.ten)
        .ground(.marked)
        .padding(.horizontal, -Space.card).padding(.top, Space.xs)
        .accessibilityElement(children: .combine)
      }
    }
    .font(Letters.note).lines(.talk).foregroundStyle(Tint.ink).textSelection(.enabled)
  }

  private func chip(_ name: String) -> some View {
    Label {
      Text(verbatim: name).font(Letters.row.weight(.regular))
    } icon: {
      Image(systemName: "lock").font(Letters.chevron)
    }
    .labelIconToTitleSpacing(Space.tight)
    .padding(.horizontal, Space.s)
    .frame(height: Self.chipHeight)
    .background(Tint.fill, in: .rect(cornerRadius: Corner.fileKind))
    .accessibilityLabel("\(name) in the vault")
  }

  private static var chipHeight: CGFloat { Compat.grown(24) }
  private static var number: CGFloat { Compat.grown(26) }
}

/// A field to say one thing in, where a talk has its composer.
public struct AskField: View {
  private let prompt: String
  @Binding private var text: String
  private let id: String
  private let send: () -> Void

  public init(_ prompt: String, text: Binding<String>, id: String, send: @escaping () -> Void) {
    self.prompt = prompt
    _text = text
    self.id = id
    self.send = send
  }

  public var body: some View {
    let isReady = !text.trimmingCharacters(in: .whitespaces).isEmpty
    HStack(spacing: Space.s) {
      TextField(prompt, text: $text, prompt: Text(verbatim: prompt).foregroundStyle(Tint.text2))
        .takesClicks(across: Space.card, down: Space.ten)
        .textFieldStyle(.plain).font(Letters.entry).foregroundStyle(Tint.ink)
        .onSubmit { if isReady { send() } }
        .accessibilityIdentifier(id)
      Button(action: send) {
        ComposerButton(.send, isReady: isReady).accessibilityLabel("Send")
      }
      .buttonStyle(.plain).disabled(!isReady)
    }
    .padding(.leading, Space.card).padding(.trailing, (Size.field - Size.fieldButton) / 2)
    .frame(minHeight: Size.field)
    .floating(.field)
  }
}
