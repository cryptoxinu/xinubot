import Look
import SwiftUI
import XinuProtocol

/// The head of a card: what it is, and at the right one word that the bot chose, else when it was read.
struct KitHead: View {
  @Environment(KitModel.self) private var model

  var body: some View {
    WithClock { clock in
      Sides {
        Text(verbatim: model.view.title).letters(.title).foregroundStyle(Tint.ink).cut()
          .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
      } note: {
        if let aside = aside(clock) {
          Text(verbatim: aside).letters(.smallNumbers).foregroundStyle(Tint.text2).wraps()
        }
      }
    }
  }

  private func aside(_ clock: Clock) -> String? {
    if case .waiting = model.freshness { return nil }
    let read = model.view.asOf.map(clock.read)
    if case .old = model.freshness { return read.map(KitWords.asOf) }
    for case .choice(let block) in model.view.blocks where block.kind == .quiz {
      let quiz = Rules.quiz(block, state: model.ruling)
      return KitWords.place(quiz.place, of: quiz.of)
    }
    return model.view.aside?.amount(clock, in: model.view) ?? read
  }
}

/// A view as a card in the talk, without the ground of the card: the lead and at most three more parts.
public struct KitCard: View {
  private let model: KitModel
  private let bot: BotFace
  /// Its frame has the distances to the edges already.
  private let isFramed: Bool
  private let act: @MainActor @Sendable (KitOutgoing) -> Void

  public init(
    _ model: KitModel, bot: BotFace, isFramed: Bool = false,
    act: @escaping @MainActor @Sendable (KitOutgoing) -> Void
  ) {
    self.model = model
    self.bot = bot
    self.isFramed = isFramed
    self.act = act
  }

  public var body: some View {
    let compose = Compose(model)
    let card = compose.card
    VStack(alignment: .leading, spacing: 0) {
      if let picture = card.picture { BlockView(block: picture).environment(\.kitLeads, true) }
      VStack(alignment: .leading, spacing: KitSpace.card) {
        KitHead()
        KitContent(compose: compose) {
          ForEach(card.blocks, id: \.id) { block in
            BlockView(block: block).environment(\.kitLeads, block.id == compose.lead?.id)
          }
          FixedNotes()
          FootLines()
          KitFoot(actions: card.foot)
        }
      }
      // A slider draws the next part close to its line. With nothing below, its knob keeps clear of the edge.
      .padding(.bottom, card.endsInKnob ? -KitSpace.slider : 0)
      .padding(.horizontal, isFramed ? 0 : KitSpace.edgeSide)
      .padding(.top, isFramed ? 0 : KitSpace.edgeTop)
      .padding(.bottom, isFramed ? 0 : KitSpace.edgeBottom)
    }
    .environment(\.kitForm, .card)
    .kitScreen(model, bot: bot, act: act)
  }
}

/// What a view holds, or what stands there before anything does.
struct KitContent<Parts: View>: View {
  let compose: Compose
  @ViewBuilder let parts: Parts
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form

  var body: some View {
    if case .waiting(let line) = model.freshness {
      VStack(alignment: .leading, spacing: KitSpace.card) {
        WaitingView(line: line)
        FixedNotes()
      }
    } else if let start = compose.start {
      VStack(alignment: .leading, spacing: KitSpace.card) {
        EmptyKit(how: start.how)
        FixedNotes()
        FootLines()
        KitFoot(actions: form == .card ? Compose.few(start.actions) : start.actions)
      }
    } else {
      parts
    }
  }
}

/// The acts at the foot: quiet ones left, the pill right.
struct KitFoot: View {
  let actions: [Action]

  var body: some View {
    if !actions.isEmpty {
      let quiet = actions.filter { $0.role == .quiet }
      let pills = actions.filter { $0.role != .quiet }
      // With no pill the last of two words stands where it would.
      let isApart = pills.isEmpty && quiet.count > 1
      let left = isApart ? Array(quiet.dropLast()) : quiet
      let right = isApart ? Array(quiet.suffix(1)) : pills
      ViewThatFits(in: .horizontal) {
        Acts {
          each(left)
        } words: {
        } main: {
          // Else half of what is left goes to the empty middle, and a pill breaks its words.
          each(right).layoutPriority(1)
        }
        VStack(alignment: .leading, spacing: Space.l) {
          each(right)
          each(left)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
  }

  private func each(_ actions: [Action]) -> some View {
    ForEach(actions, id: \.id) { action in
      if action.role == .quiet { KitWord(action: action) } else { KitPill(action: action) }
    }
  }
}

/// What code says under every view of its kind. A bot can ask for one and never take one away.
struct FixedNotes: View {
  @Environment(KitModel.self) private var model

  /// What a row that is always shown says with the same words and more is not said twice.
  private var notes: [FixedNote] {
    let rows = model.view.blocks.flatMap { block -> [ListRow] in
      if case .list(let list) = block { list.rows.filter { $0.keep == true } } else { [] }
    }
    return (model.view.fixed ?? []).filter { note in
      guard note.kind == .notChecked, let text = note.text, !text.isEmpty else { return true }
      let bare = text.trimmingCharacters(in: ["."])
      return !rows.contains { $0.title.hasPrefix(bare) }
    }
  }

  var body: some View {
    ForEach(Array(notes.enumerated()), id: \.offset) { _, note in
      if note.kind == .untrusted {
        KitNote(symbol: "exclamationmark.triangle") { Text(verbatim: words(note)) }
      } else {
        Text(verbatim: words(note)).letters(.small).foregroundStyle(Tint.text2).wraps()
      }
    }
  }

  private func words(_ note: FixedNote) -> String {
    if let text = note.text, !text.isEmpty { return text }
    return switch note.kind {
    case .paper: KitWords.paper
    case .notChecked, .unknown: KitWords.notChecked
    case .untrusted: KitWords.untrusted
    }
  }
}

extension View {
  /// What every place gives the parts of a view.
  func kitScreen(
    _ model: KitModel, bot: BotFace, act: @escaping @MainActor @Sendable (KitOutgoing) -> Void
  ) -> some View {
    environment(model).environment(\.kitBot, bot)
      .environment(\.kitTap, KitTap(model, act))
      .modifier(LooksEachDay(model: model))
  }
}

/// Tells a view which day it is, when it comes to the screen and at midnight.
private struct LooksEachDay: ViewModifier {
  let model: KitModel
  @Environment(\.kitNow) private var fixed
  @Environment(\.calendar) private var calendar
  @Environment(\.locale) private var locale
  @Environment(\.timeZone) private var timeZone

  func body(content: Content) -> some View {
    content.onAppear(perform: look)
      .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
        // It comes on a thread of its own.
        Task { @MainActor in look() }
      }
  }

  private func look() {
    let clock = Clock(now: fixed ?? .now, locale: locale, calendar: calendar, timeZone: timeZone)
    model.look(on: clock.key(clock.now))
  }
}
