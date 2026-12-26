import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

struct WrongBody: Error {}

/// A line with a symbol: a warning, a fact about a draft, a step.
struct NoteLine: View {
  let symbol: String
  let text: Text
  var tint: Color = Tint.text2

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      Image(systemName: symbol).accessibilityHidden(true)
      text.fixedSize(horizontal: false, vertical: true)
    }
    .font(Letters.small).foregroundStyle(tint)
    .accessibilityElement(children: .combine)
  }
}

/// A name with its value, below each other when the text is large.
struct FieldLine: View {
  let name: LocalizedStringKey
  let value: AttributedString

  init(_ name: LocalizedStringKey, _ value: String) {
    self.name = name
    self.value = MarkedText.attributed(value)
  }

  var body: some View {
    FactRow(Text(name)) {
      Text(value).exactly().fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// Plain words with the usual space between two paragraphs.
struct Paragraphs: View {
  let text: String
  /// How many are shown, each with a few lines. Nil shows everything.
  let limit: Int?
  /// Hears whether any of the text is not shown.
  var onCut: (Bool) -> Void = { _ in }
  private static let lines = 8

  var body: some View {
    let all = Self.split(text)
    let isShorter = limit.map { all.count > $0 } ?? false
    VStack(alignment: .leading, spacing: Space.paragraph + Space.hair) {
      ForEach(Array(all.prefix(limit ?? all.count).enumerated()), id: \.offset) { _, part in
        Text(MarkedText.attributed(part)).lineLimit(limit == nil ? nil : Self.lines)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .backgroundPreferenceValue(Text.LayoutKey.self) { layouts in
      let isCut = isShorter || layouts.contains { $0.layout.isTruncated }
      Color.clear.onChange(of: isCut, initial: true) { onCut(isCut) }
    }
  }

  static func split(_ text: String) -> [String] {
    text.split(separator: "\n\n").map(String.init).filter { !$0.allSatisfy(\.isWhitespace) }
  }
}

/// A change as added and removed lines.
struct DiffView: View {
  let diff: String

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(
        Array(diff.split(separator: "\n", omittingEmptySubsequences: false).enumerated()),
        id: \.offset
      ) {
        _, line in
        Line(line: String(line))
      }
    }
    .clipped(to: .field)
  }

  private struct Line: View {
    let line: String

    private var word: LocalizedStringKey? {
      line.hasPrefix("+") ? "Added" : line.hasPrefix("-") ? "Removed" : nil
    }

    var body: some View {
      Text(MarkedText.attributed(line.isEmpty ? " " : line)).exactly().font(Letters.code)
        .foregroundStyle(line.hasPrefix("-") ? Tint.danger : Tint.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.m)
        .padding(.vertical, Space.hair)
        .background(line.hasPrefix("-") ? Tint.dangerSoft : Tint.fillSoft)
        .accessibilityLabel(
          word.map { Text("\(Text($0)): \(String(line.dropFirst()))") } ?? Text(line)
        )
        // An empty line has nothing to say, and would be an element without a name.
        .accessibilityHidden(line.isEmpty)
    }
  }
}

extension CardRecord {
  func answer(_ action: String, _ fields: JSONObject = [:]) -> ActionEffect {
    .answer(CardAnswerBody(action: action, fields))
  }
}
