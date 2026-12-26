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
      Text(MarkedText.attributed(question)).exactly().titleLetters()
        .accessibilityAddTraits(.isHeader)
      if let place { Text(MarkedText.attributed(place)).font(Letters.lead).exactly() }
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
        Text(MarkedText.attributed(value)).exactly().fixedSize(horizontal: false, vertical: true)
      }
    }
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

struct SheetWarning: View {
  let words: Text

  init(_ words: LocalizedStringResource) { self.words = Text(exactly: words) }
  /// Words with names in them that somebody else chose. Marks and letters that hide are shown.
  init(marked words: String) { self.words = Text(MarkedText.attributed(words)).exactly() }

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
