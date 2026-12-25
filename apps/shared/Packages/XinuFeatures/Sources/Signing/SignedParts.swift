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

struct SheetWarning: View {
  let words: LocalizedStringResource

  init(_ words: LocalizedStringResource) { self.words = words }

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      Image(systemName: "exclamationmark.triangle").accessibilityHidden(true)
      Text(exactly: words).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .font(Letters.second).foregroundStyle(Tint.danger)
    .padding(.horizontal, Space.card).padding(.vertical, Space.m)
    .ground(.warning)
    .padding(.top, Space.m)
    .accessibilityElement(children: .combine)
  }
}
