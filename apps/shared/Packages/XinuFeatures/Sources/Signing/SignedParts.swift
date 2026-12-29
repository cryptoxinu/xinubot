import Look
import SwiftUI
import XinuCards
import XinuSeal

/// The app's mark with its two words, and the time that is left.
struct SealLine: View {
  let words: LocalizedStringKey
  var until: Date?
  let now: @Sendable () -> Date

  var body: some View {
    if let until {
      TimelineView(.periodic(from: .now, by: 1)) { _ in
        SealHead(words, time: Words.countdown(until: until, now: now()) ?? "Expired")
      }
    } else {
      SealHead(words)
    }
  }
}

/// What is asked, and below it the place.
struct SheetQuestion: View {
  let question: String
  var place: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(address: MarkedText.attributed(question)).titleLetters()
        .accessibilityAddTraits(.isHeader)
      if let place { Text(address: MarkedText.attributed(place)).font(Letters.lead) }
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(.top, Space.card)
  }
}

/// A fact that gets signed: whole, with its hidden characters shown.
struct SignedFact: View {
  let name: String
  let value: String
  var bot: BotFace?

  init(_ name: String, _ value: String, bot: BotFace? = nil) {
    self.name = name
    self.value = value
    self.bot = bot
  }

  init(_ field: ActionWords.Field) { self.init(field.name, field.value) }

  var body: some View {
    FactRow(Text(verbatim: name)) {
      HStack(alignment: .firstTextBaseline, spacing: Space.s) {
        if let bot {
          Avatar(bot, size: Size.Avatar.inline)
            .alignmentGuide(.firstTextBaseline) { $0[.bottom] - Space.xs }
        }
        Text(address: MarkedText.attributed(value)).fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}

/// Of many people how many they are and the first of them. All of them stand behind one tap.
struct FirstOfMany: View {
  private static let few = 6
  private let people: [String]
  private let id: String
  @State private var isWhole = false

  /// `people`: each with every line that says who it is.
  init(_ people: [String], id: String) {
    self.people = people
    self.id = id
  }

  static func isLong(_ people: [String]) -> Bool { people.count > few }

  /// What stands there before the tap, and after it.
  static func lines(_ people: [String], isWhole: Bool) -> String {
    let shown = isWhole ? people : Array(people.prefix(few))
    return (["\(people.count) people"] + shown).joined(separator: "\n")
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(address: MarkedText.attributed(Self.lines(people, isWhole: isWhole)))
        .fixedSize(horizontal: false, vertical: true)
      if !isWhole {
        QuietAction(to: Text("Show all \(people.count)"), id: "\(id).all") { isWhole = true }
          .frame(minHeight: Size.touch)
      }
    }
    .accessibilityElement(children: .contain)
  }
}

/// The name of a part of a long sheet.
struct SheetHeading: View {
  let words: String

  init(_ words: String) { self.words = words }

  var body: some View {
    Text(MarkedText.attributed(words)).exactly().font(Letters.second.semibold)
      .fixedSize(horizontal: false, vertical: true)
      .accessibilityAddTraits(.isHeader)
      .padding(.top, Space.xl)
  }
}

/// What only somebody who knows the program can read, behind one tap. Whatever stands in it is told above in plain words.
struct TechnicalDetails<Content: View>: View {
  let id: String
  var isOpen = false
  @ViewBuilder let content: Content

  var body: some View {
    SheetFold("Technical details", hide: "Hide the technical details", id: id, isOpen: isOpen) {
      content
    }
  }
}

/// More of what is told above in short, behind one tap.
struct SheetFold<Content: View>: View {
  let show, hide: LocalizedStringKey
  let id: String
  @State private var isOpen: Bool
  private let content: Content

  init(
    _ show: LocalizedStringKey, hide: LocalizedStringKey, id: String, isOpen: Bool = false,
    @ViewBuilder content: () -> Content
  ) {
    (self.show, self.hide, self.id) = (show, hide, id)
    _isOpen = State(initialValue: isOpen)
    self.content = content()
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      QuietAction(to: Text(isOpen ? hide : show), id: id) { isOpen.toggle() }
        .frame(minHeight: Size.touch)
      if isOpen { content }
    }
    .padding(.top, Space.s)
  }
}

struct SheetWarning: View {
  let words: Text

  init(_ words: LocalizedStringResource) { self.words = Text(exactly: words) }
  /// Words with names in them that somebody else chose. Marks and letters that hide are shown.
  init(marked words: String) { self.words = Text(address: MarkedText.attributed(words)) }

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      Image(systemName: "exclamationmark.triangle").accessibilityHidden(true)
      words.fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .font(Letters.second).foregroundStyle(Tint.danger)
    .padding(.horizontal, Space.card).padding(.vertical, Space.m)
    .ground(.warning)
    .padding(.top, Space.m)
    .accessibilityElement(children: .combine)
  }
}
