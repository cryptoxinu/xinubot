import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// A part of the page about updates, in a card of its own.
struct UpdateCard<Content: View>: View {
  let title: String
  let id: String
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(verbatim: title).font(Letters.second.medium).foregroundStyle(Tint.text2)
        .accessibilityAddTraits(.isHeader)
      content
    }
    .font(Letters.message).foregroundStyle(Tint.ink).multilineTextAlignment(.leading)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier(id)
  }
}

/// What each version brought, this one first and the others behind one tap.
struct NewsParts: View {
  let news: [UpdateNews]
  @State private var showsAll = false

  init(news: [UpdateNews]) { self.news = news }

  var body: some View {
    ForEach(showsAll ? news : Array(news.prefix(1)), id: \.version) { one in
      UpdateCard(title: "What came with version \(one.version)", id: "update.news.\(one.version)") {
        Text(MarkedText.attributed(GrowthWords.lines(one)))
      }
    }
    if news.count > 1, !showsAll {
      QuietAction(to: Text("What came before"), id: "update.news.more") { showsAll = true }
    }
  }
}

/// What a bot got with a version, the way back from it, and what still asks.
struct BotPart: View {
  let bot: GrowthWords.Bot
  let look: () -> Void
  let undo: (String) -> Void

  var body: some View {
    UpdateCard(title: bot.title, id: "update.bot.\(bot.slug)") {
      Text(verbatim: bot.text)
      if !bot.offers.isEmpty || bot.undo != nil {
        ButtonRow {
          if !bot.offers.isEmpty {
            Pill("Compare", .pale, size: .small, id: "update.offer.\(bot.slug)", action: look)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
          if let version = bot.undo {
            Pill("Undo", .pale, size: .small, id: "update.undo.\(bot.slug)") { undo(version) }
              .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
        .padding(.top, Space.xs)
      }
    }
  }
}

/// What runs out, each with its day and what to do.
struct EndingsPart: View {
  let endings: [GrowthWords.Ending]

  var body: some View {
    UpdateCard(title: "What runs out", id: "update.endings") {
      ForEach(endings) { one in
        VStack(alignment: .leading, spacing: Space.tight) {
          Text(verbatim: one.name)
          if let day = one.day { Text(verbatim: day).foregroundStyle(Tint.text2) }
          Text(verbatim: one.action).font(Letters.second).foregroundStyle(Tint.text2)
        }
        .padding(.top, one.id == endings.first?.id ? 0 : Space.s)
        .accessibilityElement(children: .combine)
      }
    }
  }
}

/// A part that is on trial, with its switch for all bots and, behind a tap, for each.
struct TrialPart: View {
  let trial: GrowthWords.Trial
  let turn: (Bool, Slug?) -> Void
  @State private var showsBots = false

  init(trial: GrowthWords.Trial, turn: @escaping (Bool, Slug?) -> Void) {
    (self.trial, self.turn) = (trial, turn)
  }

  var body: some View {
    UpdateCard(title: "On trial: \(trial.name)", id: "update.trial.\(trial.id)") {
      Text(verbatim: trial.line)
      Text(verbatim: trial.stands).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("update.trial.\(trial.id).stands")
      Pill(
        trial.isOn ? "Switch it off" : "Switch it on", .pale, size: .small,
        id: "update.trial.\(trial.id).all"
      ) { turn(!trial.isOn, nil) }
      .padding(.top, Space.xs)
      if showsBots {
        ForEach(trial.bots, id: \.bot) { bot in
          Toggle(isOn: Binding(get: { bot.on }, set: { turn($0, bot.bot) })) {
            Text(verbatim: bot.name)
          }
          .frame(minHeight: Size.touch)
          .accessibilityIdentifier("update.trial.\(trial.id).\(bot.bot)")
        }
      } else if trial.bots.count > 1 {
        QuietAction(to: Text("Choose for each bot"), id: "update.trial.\(trial.id).each") {
          showsBots = true
        }
        .frame(minHeight: Size.touch)
      }
    }
  }
}
