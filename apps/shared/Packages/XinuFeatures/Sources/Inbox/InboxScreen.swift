import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// The same dismiss answer can end a renewal once the old permission runs out.
struct InboxDismissal {
  let card: CardRecord
  let action: CardAction

  func matches(_ current: CardRecord, _ offered: CardAction?) -> Bool {
    current == card && offered?.id == action.id && offered?.ends == action.ends
  }
}

extension EnvironmentValues {
  /// So long an answer in "Needs you" can be taken back before it goes out. Only the demo asks for another time.
  @Entry public var inboxUndo: Duration = .seconds(5)
}

/// Everything that waits for the owner, across all bots, the soonest first.
struct InboxScreen: View {
  let model: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var outbox: [CardId: OutboxItem] = [:]
  @State private var passed: [CardId: (intent: InboxDismissal, timer: Task<Void, Never>)] = [:]
  @State private var isPausing = false
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.inboxUndo) private var undo

  var body: some View {
    TimelineView(.periodic(from: .now, by: 30)) { _ in
      let rows = model.suggestions.inbox(cards)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          if model.workspace.link == .paused { paused }
          ForEach(newDevices, id: \.id) { device in
            newDevice(device)
            if device.id != newDevices.last?.id || !kept.isEmpty || !rows.isEmpty {
              Hairline().padding(.horizontal, Space.page)
            }
          }
          if !kept.isEmpty {
            neverSent
            if !rows.isEmpty { Hairline().padding(.horizontal, Space.page) }
          }
          if isQuiet, !isCentred { nothing.padding(.top, Space.l) }
          ForEach(rows) { row in
            switch row {
            case .card(let card): block(card)
            case .suggestions(let count): suggestions(count)
            }
            if row.id != rows.last?.id { Hairline().padding(.horizontal, Space.page) }
          }
          if !isCentred { past.padding(.top, Space.xl) }
        }
        .padding(.top, -Space.s).padding(.bottom, Space.xxl).pageWidth()
      }
      .swipeActionsContainer()
    }
    .overlay {
      if isCentred {
        VStack(spacing: 0) {
          nothing.padding(.bottom, pastCount == 0 ? Size.emptyLift : Size.emptyLiftOverMore)
            .frame(maxHeight: .infinity)
          past
        }
      }
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        if Compat.isPhone {
          RoundButton("Back", "chevron.left", id: "header.back") { dismiss() }
        }
        TitlePill("Needs you")
      } trailing: {
        // It would hold the copy, and the owner who reaches for it means the real bots.
        if model.workspace.link == .live, !model.workspace.isTryOut {
          RoundButton(isPausing ? "One moment" : "Pause everything", "pause", id: "inbox.pause") {
            pause()
          }
          .disabled(isPausing)
        }
      }
      .padding(.bottom, Space.tight)
    }
    .background(Tint.canvas)
    .accessibilityElement(children: .contain).accessibilityIdentifier("inbox")
    .task {
      for await items in model.workspace.store.observeOutbox() {
        outbox = Dictionary(
          items.filter { $0.mutation.kind != .seen }.compactMap { item in
            item.mutation.cardId.map { ($0, item) }
          }
        ) { $1 }
      }
    }
    .rereads(model.workspace, stage, on: model.workspace.news.rules) {
      await model.suggestions.load()
    }
    .onDisappear { for id in Array(passed.keys) { send(id) } }
  }

  private var cards: [CardRecord] { model.needs }
  private var newDevices: [DeviceRecord] { model.workspace.newDevices }
  private var kept: [OutboxItem] { model.workspace.kept }
  private var isQuiet: Bool {
    cards.isEmpty && newDevices.isEmpty && kept.isEmpty && model.suggestions.all.isEmpty
  }

  private var ranOut: [CardRecord] { model.ranOut(now: model.workspace.now()) }
  /// That nothing waits stands in the middle of the page, unless there is more below it than one line.
  private var isCentred: Bool { isQuiet && !textSize.isAccessibilitySize && pastCount < 2 }
  private var pastCount: Int { ranOut.count + (model.earlier.isEmpty ? 0 : 1) }

  /// The page says "Paused" when the Mac says so, and not before. Without a connection there is no button: a tap that
  /// waits would be a promise.
  private func pause() {
    isPausing = true
    Task {
      do { try await model.workspace.pause() } catch { stage.problem = Words.problem(error) }
      isPausing = false
    }
  }

  private var paused: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      CardHead(
        Text("Paused"), line: Text("Your bots do nothing until you let them work again."))
      Pill("Let them work again", id: "inbox.resume") {
        Task { await stage.perform(.sign(.owner(OwnerAsk.resume)), card: nil) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card).padding(.horizontal, Space.l).padding(.vertical, Space.m)
    .accessibilityElement(children: .contain).accessibilityIdentifier("inbox.paused")
  }

  private var nothing: some View {
    Hero(
      model.pinned.first?.face ?? .app, state: .done, title: Text("Nothing needs you"),
      line: Text("Your bots will ask here when something does."))
  }

  private func status(_ card: CardRecord) -> CardStatus {
    let item = outbox[card.id]
    return CardStatus(
      state: card.state, outbox: item?.state, held: item?.held?.id, link: model.workspace.link,
      refusal: item?.lastError, canApprove: model.workspace.canApprove,
      isTryOut: model.workspace.isTryOut,
      noOK: model.workspace.whyNoOK(card), now: model.workspace.now())
  }

  // MARK: One thing

  /// No bot asks about it, so it is no card. The answer stands on the page of the devices.
  private func newDevice(_ device: DeviceRecord) -> some View {
    Button {
      go(.device)
    } label: {
      ListRow(
        Text(MarkedText.attributed(device.name)), line: Text("New device. Was this you?")
      ) {
        Tile(device.kind == .phone ? "iphone" : "display")
      } end: {
        if let time = model.workspace.arrival(of: device.id) {
          Text(verbatim: Words.when(time, now: model.workspace.now()))
        }
      }
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine).accessibilityIdentifier("inbox.newdevice")
  }

  private var neverSent: some View {
    Button {
      go(.kept)
    } label: {
      ListRow(
        Text(kept.count == 1 ? "1 message was not sent" : "\(kept.count) messages were not sent"),
        line: Text("You wrote it for the Mac before this one.")
      ) {
        Tile("tray")
      } end: {
      }
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine).accessibilityIdentifier("inbox.kept")
  }

  private func suggestions(_ count: Int) -> some View {
    Button {
      go(.suggestions)
    } label: {
      ListRow(
        Text(count == 1 ? "1 suggestion" : "\(count) suggestions"),
        line: Text("What your bots would like to remember or change.")
      ) {
        Tile("lightbulb")
      } end: {
      }
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine).accessibilityIdentifier("inbox.suggestions")
  }

  @ViewBuilder private func block(_ card: CardRecord) -> some View {
    let bot = model.face(of: card.threadId)
    if let pending = passed[card.id], pending.intent.card == card {
      PassedNeed(card: card, bot: bot, answer: pending.intent.action.title) { take(back: card) }
    } else {
      question(card, bot)
        .swipeActions(edge: .trailing) {
          // Where the card would end something, its own button says so, and no swipe does it.
          if let action = away(card), action.isNotNow {
            Button("Not now", systemImage: "clock") { pass(card, action) }.tint(Tint.fill)
          }
        }
    }
  }

  private func question(_ card: CardRecord, _ bot: BotFace) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        go(.thread(card.threadId))
      } label: {
        VStack(alignment: .leading, spacing: 0) {
          let layout =
            textSize.isAccessibilitySize ? AnyLayout(Self.stacked) : AnyLayout(Self.beside)
          layout {
            HStack(spacing: Space.ten) {
              Avatar(bot, state: .needs, size: Size.Avatar.inbox)
              Text(verbatim: bot.name).font(Letters.message.medium).foregroundStyle(Tint.ink)
                .nameLines()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let time = time(card) {
              Text(verbatim: time).font(Letters.small).foregroundStyle(Tint.text2)
            }
          }
          if case .proposal(let body) = card.body, body.metricRev != nil {
            Text("Company figures").font(Letters.lead).padding(.top, Space.ten)
          } else {
            NeedText(card: card).padding(.top, Space.ten)
          }
        }
        .contentShape(.rect)
      }
      .buttonStyle(RowStyle())
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("inbox.\(card.kind)")
      let state = status(card)
      let canAnswer = card.state == .open && !state.isWaiting && !stage.busy.contains(card.id)
      let proposal = model.suggestions.match(card)
      if let proposal {
        SuggestionSource(proposal: proposal, roster: model, go: go).padding(.top, Space.m)
      }
      if let body = Suggestions.shown(card), body.metricRev != nil {
        MetricProposalView(focus: .card(body), stage: stage)
          .disabled(!canAnswer).padding(.top, Space.m)
      } else if let proposal, proposal.isCompanyFigure {
        MetricProposalView(focus: .suggestion(proposal), stage: stage)
          .disabled(!canAnswer).padding(.top, Space.m)
      } else if canAnswer, case .question(let question) = card.body,
        (question.options ?? []).count > 2
      {
        // More than two answers are read before one is chosen, so they stand in the talk.
        answer(card)
      } else if canAnswer, case .proposal = card.body, proposal == nil {
        // A card can arrive before its source. Never fall through to a one-tap acceptance.
        VStack(alignment: .leading, spacing: Space.s) {
          Text("The source of this suggestion is not available yet.")
            .font(Letters.small).foregroundStyle(Tint.text2)
          if model.workspace.link.isLive {
            QuietAction(to: Text("Look again"), id: "inbox.proposal.reload") {
              Task { await model.suggestions.load() }
            }
          }
        }
        .padding(.top, Space.m)
      } else if canAnswer, let proposal = model.suggestions.record(of: card),
        proposal.kind != .rule
      {
        SuggestionActs(proposal: proposal, roster: model, stage: stage, go: go)
          .padding(.top, Space.m)
      } else if canAnswer, stage.catalog.actions(card, state).isEmpty {
        answer(card)
      } else {
        CardActs(card, status: state, stage: stage) { pass(card, $0) }
          .padding(.top, Space.m)
      }
    }
    .padding(.horizontal, Space.page).padding(.vertical, Space.l)
  }

  private func answer(_ card: CardRecord) -> some View {
    Pill("Answer", .pale, id: "inbox.answer") { go(.thread(card.threadId)) }
      .frame(maxWidth: .infinity, alignment: .trailing).padding(.top, Space.m)
  }

  /// The time stands beside the name, and below it when the letters are large.
  private static var beside: HStackLayout { HStackLayout(spacing: Space.s) }
  private static var stacked: VStackLayout {
    VStackLayout(alignment: .leading, spacing: Space.hair)
  }

  private func time(_ card: CardRecord) -> String? {
    card.endsAt.flatMap {
      Words.timeLeft(until: Date(millis: $0), now: model.workspace.now(), isShort: true)
    }
  }

  // MARK: Put away

  /// What puts the card away: "Not now", or the button that ends what it is about.
  private func away(_ card: CardRecord) -> CardAction? {
    stage.catalog.actions(card, status(card)).first(where: \.putsAway)
  }

  private func pass(_ card: CardRecord, _ action: CardAction) {
    passed[card.id]?.timer.cancel()
    let timer = Task { [undo] in
      try? await Task.sleep(for: undo)
      if !Task.isCancelled { send(card.id) }
    }
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
      passed[card.id] = (InboxDismissal(card: card, action: action), timer)
    }
  }

  private func take(back card: CardRecord) {
    passed[card.id]?.timer.cancel()
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) { passed[card.id] = nil }
  }

  private func send(_ id: CardId) {
    guard let pending = passed.removeValue(forKey: id) else { return }
    pending.timer.cancel()
    let intent = pending.intent
    Task {
      guard let card = cards.first(where: { $0.id == id }), intent.matches(card, away(card))
      else { return }
      await stage.perform(intent.action.effect, card: card)
    }
  }

  // MARK: What was

  private var past: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      if !ranOut.isEmpty { expired }
      if !model.earlier.isEmpty { earlier }
    }
  }

  private var earlier: some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("Earlier")
      ForEach(model.earlier.prefix(cards.isEmpty ? 1 : 3), id: \.id) { card in
        EarlierNeed(card: card, bot: model.face(of: card.threadId), now: model.workspace.now()) {}
      }
    }
  }

  /// Nothing here is signed or sent by a tap: a draft and an approval come back as a new card, and for all else a request
  /// stands ready in the talk.
  private var expired: some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("Recently expired")
      ForEach(ranOut, id: \.id) { card in
        EarlierNeed(card: card, bot: model.face(of: card.threadId), now: model.workspace.now()) {
          if let again = stage.catalog.actions(card, status(card)).first(where: \.afterExpiry) {
            WordButton(
              again.id == "reopen" ? "Reopen" : "Ask again", .ink, id: "inbox.\(again.id)"
            ) {
              Task { await stage.perform(again.effect, card: card) }
            }
            .disabled(stage.busy.contains(card.id) || status(card).isWaiting)
          } else if !status(card).isWaiting {
            WordButton("Ask about it", .ink, id: "inbox.ask") {
              Task {
                await model.prepareToAsk(about: card)
                go(.thread(card.threadId))
              }
            }
          }
        }
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("inbox.expired")
  }
}

/// What is asked and the line below it.
struct NeedText: View {
  let card: CardRecord

  var body: some View {
    let isWhole = NeedWords.namesPlace(card) || card.kind == CardKind.proposal.rawValue
    VStack(alignment: .leading, spacing: 0) {
      Text(address: MarkedText.attributed(NeedWords.question(card))).font(Letters.lead)
        .foregroundStyle(Tint.ink).lineLimit(isWhole ? nil : 4)
      if let line = NeedWords.line(card) {
        Text(address: MarkedText.attributed(line)).font(Letters.second)
          .foregroundStyle(Tint.text2).lineLimit(isWhole ? nil : 2)
      }
      // Nobody says yes to a change that they did not see.
      if case .proposal(let proposal) = card.body {
        if let task = proposal.task {
          ProposedTaskNote(task: task, diff: proposal.diff).padding(.top, Space.m)
        } else {
          ProposalText(proposal.diff).padding(.top, Space.m)
        }
      }
    }
    .multilineTextAlignment(.leading)
  }
}

/// In the place of a question that was put off a moment ago.
struct PassedNeed: View {
  let card: CardRecord
  let bot: BotFace
  /// What the button said.
  var answer: LocalizedStringResource?
  let undo: () -> Void

  var body: some View {
    HStack(spacing: Space.ten) {
      Avatar(bot, state: .waiting, size: Size.Avatar.inbox)
      Text(address: Self.words(card, answer)).font(Letters.message)
        .foregroundStyle(Tint.text2).lineLimit(NeedWords.namesPlace(card) ? nil : 1)
        .frame(maxWidth: .infinity, alignment: .leading)
      WordButton("Undo", .ink, id: "inbox.undo", action: undo)
    }
    .padding(.horizontal, Space.page).frame(minHeight: Size.row)
  }

  static func words(_ card: CardRecord, _ answer: LocalizedStringResource?) -> String {
    "\(NeedWords.whole(card)) \(answer.map { String(localized: $0) } ?? "Not now")."
  }
}

/// What was asked before, and how that ended.
struct EarlierNeed<End: View>: View {
  let card: CardRecord
  let bot: BotFace
  let now: Date
  @ViewBuilder let end: End

  var body: some View {
    ListRow(
      Text(address: NeedWords.whole(card)), line: Text(verbatim: ending),
      isWhole: NeedWords.namesPlace(card)
    ) {
      Avatar(bot, size: Size.Avatar.list)
    } end: {
      end
    }
  }

  private var ending: String {
    // Only a check on a website can be lost, with its page.
    if card.state == .lost { return Words.pageIsGone }
    let isOver = card.state == .expired
    let words = isOver ? "Ran out of time" : Words.done(card)
    guard let end = isOver ? card.endsAt : card.resolvedAt else { return words }
    return "\(words) \(Words.at(Date(millis: end), now: now))"
  }
}
