import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// A sentence of the app that may name an account or a service.
struct Say: View {
  let words: String
  var font = Letters.message
  var colour = Tint.text2

  init(_ words: String, font: Font = Letters.message, colour: Color = Tint.text2) {
    (self.words, self.font, self.colour) = (words, font, colour)
  }

  var body: some View {
    Text(verbatim: words).exactly().font(font).foregroundStyle(colour)
      .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
  }
}

/// The large button of a sheet with words that hold a name.
struct BigPill: View {
  let words: String
  var kind = PillKind.main
  let id: String
  let action: () async -> Void

  init(_ words: String, _ kind: PillKind = .main, id: String, action: @escaping () async -> Void) {
    (self.words, self.kind, self.id, self.action) = (words, kind, id, action)
  }

  var body: some View {
    Pill(kind, size: .large, id: id) {
      Task { await action() }
    } words: {
      PillWords(title: Text(verbatim: words).exactly())
    }
  }
}

/// A part of a sentence that a tap takes out and puts back.
struct PartPill: View {
  let name: String
  let isOn: Bool
  let id: String
  let toggle: () -> Void

  var body: some View {
    Button(action: toggle) {
      HStack(spacing: Space.xs) {
        Text(verbatim: name).strikethrough(!isOn).font(Letters.note.medium)
        Image(systemName: isOn ? "checkmark" : "plus").font(Letters.chevron)
          .accessibilityHidden(true)
      }
      .foregroundStyle(isOn ? Tint.ink : Tint.text2)
      .padding(.horizontal, Space.m).frame(minHeight: Size.pillSmall)
      .background(isOn ? Tint.fill : Tint.fillSoft, in: .capsule)
      .frame(minHeight: Size.target).contentShape(.rect)
    }
    .buttonStyle(RowStyle())
    .sensoryFeedback(.selection, trigger: isOn)
    .accessibilityAddTraits(isOn ? [.isToggle, .isSelected] : .isToggle)
    .accessibilityIdentifier(id)
  }
}

/// "Xinu Bot will read your mail and calendar", where every part can be tapped.
struct SuiteSentence: View {
  let parts: [ServicePart]
  @Binding var leftOut: Set<String>

  var body: some View {
    Sentence(alignment: .center) {
      // Each word has a place of its own, and VoiceOver says them as one.
      ForEach(Array(Self.start.split(separator: " ").enumerated()), id: \.offset) { index, part in
        word(String(part)).accessibilityLabel(Self.start).accessibilityHidden(index > 0)
      }
      ForEach(Array(parts.enumerated()), id: \.element.id) { index, part in
        if index > 0, index == parts.count - 1 { word("and") }
        HStack(spacing: Space.hair) {
          PartPill(
            name: ConnectionWords.small(part.name), isOn: !leftOut.contains(part.id),
            id: "part.\(part.id)"
          ) { toggle(part.id) }
          if index < parts.count - 2 {
            word(",").accessibilityHidden(true)
          } else if index == parts.count - 1 {
            word(".").accessibilityHidden(true)
          }
        }
      }
    }
  }

  private static let start = "Xinu Bot will read your"

  private func word(_ word: String) -> some View {
    Text(verbatim: word).font(Letters.note).foregroundStyle(Tint.ink)
  }

  /// One part stays, for without any there is nothing to connect.
  private func toggle(_ part: String) {
    if leftOut.remove(part) == nil, leftOut.count + 1 < parts.count { leftOut.insert(part) }
  }
}
