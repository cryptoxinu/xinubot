import SwiftUI
import XinuCompat

/// One of several things to choose from: a key with a letter, and the choice.
public struct ChoiceRow: View {
  public enum State: Sendable { case open, picked, passedOver }

  private let key: String
  private let text: Text
  private let state: State
  private let id: String
  private let action: () -> Void
  @SwiftUI.State private var picks = 0
  @Environment(\.dynamicTypeSize) private var textSize

  public init(
    key: String, text: Text, state: State = .open, id: String, action: @escaping () -> Void
  ) {
    self.key = key
    self.text = text
    self.state = state
    self.id = id
    self.action = action
  }

  /// The letter of a place in the list. After Z the numbers go on.
  public static func key(_ index: Int) -> String {
    guard index < 26, let letter = Unicode.Scalar(65 + index) else { return "\(index + 1)" }
    return String(Character(letter))
  }

  /// The place in the list that a letter stands for. Capitals or not, it is the same key.
  static func index(of key: Character) -> Int? {
    guard key.isLetter, let code = key.asciiValue else { return nil }
    return Int(code & 0b1101_1111) - 65
  }

  public var body: some View {
    Button {
      picks += 1
      action()
    } label: {
      HStack(spacing: Space.m) {
        KeyCap(key, isPicked: state == .picked).accessibilityHidden(true)
        text.font(state == .picked ? Letters.message.medium : Letters.message)
          .foregroundStyle(state == .passedOver ? Tint.text2 : Tint.ink)
          .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      // Large letters fill the height of a row, and one choice would run on into the next.
      .padding(.vertical, textSize.isAccessibilitySize ? Space.s : 0)
      .frame(minHeight: Compat.isPhone ? Size.touch : Size.choice)
    }
    .buttonStyle(RowStyle())
    .sensoryFeedback(.selection, trigger: picks)
    .accessibilityAddTraits(state == .picked ? .isSelected : [])
    .accessibilityIdentifier(id)
  }
}

/// Several rows to choose from. Each is as high as a finger needs, so the first and the last stand closer to what is
/// around them, by no more than the room beside a key, or a card would cut the key off.
public struct ChoiceList<Rows: View>: View {
  private let rows: Rows

  public init(@ViewBuilder rows: () -> Rows) { self.rows = rows() }

  public var body: some View {
    VStack(spacing: 0) { rows }
      .padding(.top, -Space.xs).padding(.bottom, Compat.isPhone ? -Space.s : -Space.xs)
  }
}

extension View {
  /// On the Mac the letters pick, once the list has the keyboard: a click beside the rows or the Tab key gives it that.
  /// While the owner writes in the composer a letter stays a letter.
  @ViewBuilder public func pickedByLetters(_ count: Int, pick: @escaping (Int) -> Void)
    -> some View
  {
    if Compat.isPhone {
      self
    } else {
      modifier(PickedByLetters(count: count, pick: pick))
    }
  }
}

private struct PickedByLetters: ViewModifier {
  let count: Int
  let pick: (Int) -> Void
  @FocusState private var hasKeyboard: Bool

  func body(content: Content) -> some View {
    content
      // The rows fill their list, so what can be clicked beside them is the edge of the card.
      .background {
        Color.clear.contentShape(.rect).onTapGesture { hasKeyboard = true }
          .padding(.horizontal, -Space.l).accessibilityHidden(true)
      }
      .focusShape(.rect(cornerRadius: Corner.tile).inset(by: -Space.xs))
      .focusable(interactions: .edit)
      .focused($hasKeyboard)
      .onKeyPress(characters: .letters, phases: .down) { press in
        guard press.modifiers.isSubset(of: [.shift, .capsLock]),
          let index = press.characters.first.flatMap(ChoiceRow.index), index < count
        else { return .ignored }
        pick(index)
        return .handled
      }
  }
}

struct KeyCap: View {
  let letter: String
  let isPicked: Bool

  init(_ letter: String, isPicked: Bool) {
    self.letter = letter
    self.isPicked = isPicked
  }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: Corner.key)
    Text(verbatim: letter).font(Letters.caption.medium)
      .foregroundStyle(isPicked ? Tint.canvas : Tint.text2)
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
      .frame(minWidth: Size.key, minHeight: Size.key)
      .background(isPicked ? Tint.ink : Tint.fillSoft, in: shape)
      .overlay { if !isPicked { shape.strokeBorder(Tint.hairline, lineWidth: Size.line) } }
  }
}

/// One of a few answers in words, each with a line that says what it means.
public struct AnswerRow: View {
  private let title: Text
  private let line: Text?
  private let isPicked: Bool
  private let prominentCheck: Bool
  private let id: String
  private let action: () -> Void
  @ScaledMetric(relativeTo: .callout) private var checkSize = Size.pointer
  @Environment(\.dynamicTypeSize) private var textSize

  public init(
    _ title: Text, line: Text? = nil, isPicked: Bool, prominentCheck: Bool = false,
    id: String, action: @escaping () -> Void
  ) {
    self.title = title
    self.line = line
    self.isPicked = isPicked
    self.prominentCheck = prominentCheck
    self.id = id
    self.action = action
  }

  public var body: some View {
    // Large letters are higher than a circle at the top of the row, which would stand above its own line then.
    let isOnLine = prominentCheck || textSize.isAccessibilitySize
    Button(action: action) {
      HStack(alignment: isOnLine ? .firstTextBaseline : .top, spacing: Space.card) {
        if isOnLine {
          let side = min(Size.touch, max(Size.pointer, checkSize))
          // One line in the title's font gives the circle its centre and its baseline at every size.
          Text(verbatim: "x").font(Letters.message.medium).hidden()
            .frame(width: side).frame(minHeight: side)
            .overlay { RoundCheck(isPicked: isPicked, side: side, prominent: prominentCheck) }
            .accessibilityHidden(true)
        } else {
          RoundCheck(isPicked: isPicked).padding(.top, Size.line * 2)
        }
        VStack(alignment: .leading, spacing: 0) {
          title.font(Letters.message.medium).foregroundStyle(Tint.ink)
          if let line { line.font(Letters.second).foregroundStyle(Tint.text2) }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(.vertical, Space.m)
    }
    .buttonStyle(RowStyle())
    .accessibilityAddTraits(isPicked ? .isSelected : [])
    .accessibilityIdentifier(id)
  }
}

struct RoundCheck: View {
  let isPicked: Bool
  var side = Size.pointer
  var prominent = false

  var body: some View {
    Circle().fill(isPicked ? Tint.ink : .clear)
      .overlay {
        if isPicked {
          Image(systemName: "checkmark").font(prominent ? Letters.fieldSymbol : Letters.chevron)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge).foregroundStyle(Tint.onInk)
        } else {
          Circle().strokeBorder(
            prominent ? Tint.text2 : Tint.faint, lineWidth: prominent ? Space.hair : Self.ring)
        }
      }
      .frame(width: side, height: side)
      .accessibilityHidden(true)
  }

  private static let ring: CGFloat = 1.5
}

/// A few answers side by side with one of them picked: "Always", "Ask me", "Never".
public struct ThreePills: View {
  private let titles: [LocalizedStringKey]
  private let picked: Int
  private let id: String
  private let pick: (Int) -> Void

  public init(
    _ titles: [LocalizedStringKey], picked: Int, id: String, pick: @escaping (Int) -> Void
  ) {
    self.titles = titles
    self.picked = picked
    self.id = id
    self.pick = pick
  }

  public var body: some View {
    ButtonRow {
      ForEach(Array(titles.enumerated()), id: \.offset) { index, title in
        Button {
          pick(index)
        } label: {
          Text(title).font(Letters.second.medium)
            .foregroundStyle(index == picked ? Tint.onInk : Tint.ink)
            .padding(.horizontal, Space.s)
            .frame(maxWidth: .infinity, minHeight: Self.height)
            .background(
              index == picked ? Tint.ink : Tint.fill, in: .rect(cornerRadius: Self.height / 2))
        }
        .buttonStyle(RowStyle())
        .accessibilityAddTraits(index == picked ? .isSelected : [])
        .accessibilityIdentifier("\(id).\(index)")
      }
    }
  }
  private static var height: CGFloat { Compat.isPhone ? Size.touch : Compat.grown(34) }
}
