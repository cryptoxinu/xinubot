import Look
import SwiftUI
import XinuCards

/// In the place of the signing sheet when a page only looks like the one a login belongs to. Nothing here signs.
public struct LookAlikeSheet: View {
  private let name: String
  private let asking: String
  private let belongs: String
  private let story: String
  private let close: () -> Void
  private let insist: () -> Void

  public init(
    name: String, asking: String, belongs: String, story: String, close: @escaping () -> Void,
    insist: @escaping () -> Void
  ) {
    self.name = name
    self.asking = asking
    self.belongs = belongs
    self.story = story
    self.close = close
    self.insist = insist
  }

  public var body: some View {
    let (asking, belongs) = Self.marked(asking, belongs)
    FittedSheet(id: "lookalike") {
      Label("Xinu Bot stopped this", systemImage: "exclamationmark.triangle")
        .labelIconToTitleSpacing(Space.paragraph)
        .font(Letters.small.semibold).foregroundStyle(Tint.danger)
      SheetQuestion(question: "This is not \(name)")
      VStack(alignment: .leading, spacing: Space.ten) {
        address("The page that asks", asking)
        address("Where your login belongs", belongs)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.l).padding(.vertical, Space.card)
      .ground(.warning).padding(.top, Space.l)
      Text(MarkedText.attributed(story)).font(Letters.second).foregroundStyle(Tint.text2)
        .padding(.top, Space.m)
    } foot: { _ in
      VStack(spacing: Space.tight) {
        Pill("Not now", size: .large, id: "lookalike.close", action: close)
        SheetWord("It is the right site", id: "lookalike.insist", action: insist)
      }
      .padding(.top, Corner.menu)
    }
  }

  private func address(_ label: LocalizedStringKey, _ address: AttributedString) -> some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      Text(label).font(Letters.small).foregroundStyle(Tint.text2)
      Text(address).font(Letters.address).exactly()
    }
    .accessibilityElement(children: .combine)
  }

  /// Both addresses with the letters that differ marked: what stands between the beginnings and the ends they share.
  static func marked(_ asking: String, _ belongs: String) -> (AttributedString, AttributedString) {
    let (one, other) = (Array(asking), Array(belongs))
    let shorter = min(one.count, other.count)
    let start = zip(one, other).prefix { $0 == $1 }.count
    let end = min(
      zip(one.reversed(), other.reversed()).prefix { $0 == $1 }.count, shorter - start)
    func parts(_ letters: [Character], _ mark: (inout AttributedString) -> Void) -> AttributedString
    {
      var middle = AttributedString(String(letters[start..<letters.count - end]))
      mark(&middle)
      return AttributedString(String(letters[..<start])) + middle
        + AttributedString(String(letters[(letters.count - end)...]))
    }
    return (
      parts(one) {
        $0.backgroundColor = Tint.danger
        $0.foregroundColor = Tint.onDanger
      }, parts(other) { $0.underlineStyle = .single }
    )
  }
}

/// A grey word across the foot of a sheet, as high as a finger needs.
struct SheetWord: View {
  let title: LocalizedStringKey
  let kind: WordKind
  let id: String
  let action: () -> Void

  init(
    _ title: LocalizedStringKey, _ kind: WordKind = .quiet, id: String,
    action: @escaping () -> Void
  ) {
    self.title = title
    self.kind = kind
    self.id = id
    self.action = action
  }

  var body: some View {
    WordButton(title, kind, id: id, action: action).frame(minHeight: Size.touch)
  }
}
