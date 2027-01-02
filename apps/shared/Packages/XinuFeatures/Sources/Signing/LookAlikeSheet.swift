import Look
import SwiftUI
import XinuCards

/// In the place of the signing sheet when a page only looks like the one a login belongs to, or when the letters of an
/// address can pass for others. Nothing here signs.
public struct LookAlikeSheet: View {
  private enum Shown {
    /// Known to be another one than the one it looks like.
    case fake(name: String, asking: String, belongs: String, story: String)
    /// Nobody knows which one is meant. The letters themselves are the warning.
    case strange([StrangeAddress])
  }

  private let shown: Shown
  private let close: () -> Void
  private let insist: () -> Void

  public init(
    name: String, asking: String, belongs: String, story: String, close: @escaping () -> Void,
    insist: @escaping () -> Void
  ) {
    shown = .fake(name: name, asking: asking, belongs: belongs, story: story)
    self.close = close
    self.insist = insist
  }

  init(_ strange: [StrangeAddress], close: @escaping () -> Void, insist: @escaping () -> Void) {
    shown = .strange(strange)
    self.close = close
    self.insist = insist
  }

  public var body: some View {
    FittedSheet(id: "lookalike") {
      warning
    } foot: { _ in
      foot
    }
  }

  var foot: some View {
    VStack(spacing: Space.l) {
      Pill("Do not go on", size: .large, id: "lookalike.close", action: close)
      SheetWord(insisting, id: "lookalike.insist", action: insist)
    }
    .padding(.top, Corner.menu)
  }

  @ViewBuilder var warning: some View {
    Label("Xinu Bot stopped this", systemImage: "exclamationmark.triangle")
      .labelIconToTitleSpacing(Space.paragraph)
      .font(Letters.small.semibold).foregroundStyle(Tint.danger)
    switch shown {
    case .fake(let name, let asking, let belongs, let story):
      let (asking, belongs) = Self.marked(asking, belongs)
      SheetQuestion(question: "This is not \(name)")
      addresses {
        address("The page that asks", asking)
        address("Where your login belongs", belongs)
      }
      line(Text(MarkedText.attributed(story)))
    case .strange(let all):
      SheetQuestion(
        question: all.count == 1
          ? "Look closely at this address" : "Look closely at these addresses")
      addresses {
        ForEach(all) { one in
          VStack(alignment: .leading, spacing: Space.hair) {
            address(one.isPerson ? "It would go to" : "It would lead to", one.marked)
            Text(one.why).font(Letters.second).foregroundStyle(Tint.ink)
              .fixedSize(horizontal: false, vertical: true)
            if let code = one.code { address("Written in code", AttributedString(code)) }
          }
          if one.id != all.last?.id { Hairline() }
        }
      }
      line(
        Text("Somebody may want it to look like one that you know. Go on only if you are sure."))
    }
  }

  private var insisting: LocalizedStringKey {
    guard case .strange(let all) = shown, all.contains(where: \.isPerson) else {
      return "Go on, the site is right"
    }
    return all.count == 1 ? "Go on, the address is right" : "Go on, the addresses are right"
  }

  private func addresses(@ViewBuilder _ rows: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: Space.ten) { rows() }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.l).padding(.vertical, Space.card)
      .ground(.warning).padding(.top, Space.l)
  }

  private func line(_ words: Text) -> some View {
    words.font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true).padding(.top, Space.m)
  }

  private func address(_ label: LocalizedStringKey, _ address: AttributedString) -> some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      Text(label).font(Letters.small).foregroundStyle(Tint.text2)
      Text(address: address).font(Letters.address)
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
    WordButton(title, kind, id: id, action: action).multilineTextAlignment(.center)
      .frame(minHeight: Size.touch)
  }
}
