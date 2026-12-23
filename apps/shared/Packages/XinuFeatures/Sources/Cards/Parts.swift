import Foundation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

struct WrongBody: Error {}

/// A line with a symbol: a warning, a fact about a draft, a step.
struct NoteLine: View {
  let symbol: String
  let text: Text
  var tint: Color = Tint.quiet

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      Image(systemName: symbol).foregroundStyle(tint).imageScale(.small).accessibilityHidden(true)
      text.font(.subheadline).fixedSize(horizontal: false, vertical: true)
    }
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
    VStack(alignment: .leading, spacing: Space.hair) {
      Text(name).font(.caption).foregroundStyle(Tint.quiet)
      Text(value).font(.subheadline).exactly().fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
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
    .clipShape(.rect(cornerRadius: Corner.small))
  }

  private struct Line: View {
    let line: String

    private var kind: (word: LocalizedStringKey?, tint: Color?) {
      if line.hasPrefix("+") { return ("Added", Tint.good) }
      if line.hasPrefix("-") { return ("Removed", Tint.bad) }
      return (nil, nil)
    }

    var body: some View {
      Text(MarkedText.attributed(line.isEmpty ? " " : line)).font(.callout.monospaced())
        .foregroundStyle(kind.tint ?? .primary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.m)
        .padding(.vertical, Space.hair)
        .background((kind.tint ?? .clear).opacity(0.1))
        .background(Tint.well)
        .accessibilityLabel(
          kind.word.map { Text("\(Text($0)): \(String(line.dropFirst()))") } ?? Text(line))
    }
  }
}

extension CardRecord {
  func answer(_ action: String, _ fields: JSONObject = [:]) -> ActionEffect {
    .answer(CardAnswerBody(action: action, fields))
  }
}
