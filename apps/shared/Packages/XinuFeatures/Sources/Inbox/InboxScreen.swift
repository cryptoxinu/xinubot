import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// Everything that waits for the owner, across all bots, the soonest first.
struct InboxScreen: View {
  let model: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var outbox: [CardId: OutboxItem] = [:]
  /// Said "Not now" to a moment ago. It goes out when the time to take it back is over.
  @State private var passed: [CardId: Task<Void, Never>] = [:]
  @State private var isPausing = false
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var textSize
  private static let undo: Duration = .seconds(5)

  var body: some View {
    TimelineView(.periodic(from: .now, by: 20)) { _ in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          if model.workspace.link == .paused { paused }
          ForEach(newDevices, id: \.id) { device in
            newDevice(device)
            if device.id != newDevices.last?.id || !kept.isEmpty || !alone.isEmpty || !cards.isEmpty
            {
              Hairline().padding(.horizontal, Space.page)
            }
          }
          if !kept.isEmpty {
            neverSent
            if !cards.isEmpty { Hairline().padding(.horizontal, Space.page) }
          }
          if !alone.isEmpty {
            suggestions
            if !cards.isEmpty { Hairline().padding(.horizontal, Space.page) }
          }
          if isQuiet, !isCentred { nothing.padding(.top, Space.l) }
          ForEach(cards, id: \.id) { card in
            block(card)
            if card.id != cards.last?.id { Hairline().padding(.horizontal, Space.page) }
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
        if model.workspace.link == .live {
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
          items.compactMap { item in item.mutation.cardId.map { ($0, item) } }
        ) { $1 }
      }
    }
    .rereads(model.workspace, stage, on: model.workspace.news.rules) {
      await model.suggestions.load()
    }
    .onDisappear { for card in cards where passed[card.id] != nil { send(card) } }
  }

  private var cards: [CardRecord] { model.needs }
  private var newDevices: [DeviceRecord] { model.workspace.newDevices }
  private var kept: [OutboxItem] { model.workspace.kept }
  /// Suggestions that no card shows.
  private var alone: [ProposalRecord] { model.suggestions.alone(beside: cards) }
  private var isQuiet: Bool {
    cards.isEmpty && newDevices.isEmpty && kept.isEmpty && alone.isEmpty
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
      state: card.state, outbox: item?.state, held: item?.held?.id, heldWords: item?.held?.answer,
      link: model.workspace.link,
      refusal: item?.lastError, canApprove: model.workspace.canApprove,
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

  private var suggestions: some View {
    Button {
      go(.suggestions)
    } label: {
      ListRow(
        Text(alone.count == 1 ? "1 suggestion" : "\(alone.count) suggestions"),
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
    if passed[card.id] != nil {
      PassedNeed(card: card, bot: bot) { take(back: card) }
    } else {
      question(card, bot)
        .swipeActions(edge: .trailing) {
          if later(card) != nil {
            Button("Not now", systemImage: "clock") { pass(card) }.tint(Tint.fill)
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
          NeedText(card: card).padding(.top, Space.ten)
        }
        .contentShape(.rect)
      }
      .buttonStyle(RowStyle())
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("inbox.\(card.kind)")
      if case .question(let question) = card.body, (question.options ?? []).count > 2 {
        // More than two answers are read before one is chosen, so they stand in the talk.
        answer(card)
      } else if card.state == .open, let proposal = model.suggestions.record(of: card),
        proposal.kind != .rule
      {
        SuggestionActs(proposal: proposal, roster: model, stage: stage, go: go)
          .padding(.top, Space.m)
      } else if stage.catalog.actions(card, status(card)).isEmpty, card.state == .open {
        answer(card)
      } else {
        CardActs(card, status: status(card), stage: stage) { pass(card) }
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

  // MARK: Not now

  /// What "Not now" does.
  private func later(_ card: CardRecord) -> CardAction? {
    stage.catalog.actions(card, status(card)).first(where: \.isNotNow)
  }

  private func pass(_ card: CardRecord) {
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
      passed[card.id] = Task {
        try? await Task.sleep(for: Self.undo)
        if !Task.isCancelled { send(card) }
      }
    }
  }

  private func take(back card: CardRecord) {
    passed[card.id]?.cancel()
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) { passed[card.id] = nil }
  }

  private func send(_ card: CardRecord) {
    passed[card.id]?.cancel()
    guard let action = later(card) else { return }
    Task {
      await stage.perform(action.effect, card: card)
      passed[card.id] = nil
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
    // Where an act would go is never cut, however long the address is.
    let isWhole = [CardKind.approval, .proposal].map(\.rawValue).contains(card.kind)
    VStack(alignment: .leading, spacing: 0) {
      Text(MarkedText.attributed(NeedWords.question(card))).exactly().font(Letters.lead)
        .foregroundStyle(Tint.ink).lineLimit(isWhole ? nil : 4)
      if let line = NeedWords.line(card) {
        Text(MarkedText.attributed(line)).exactly().font(Letters.second)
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
  let undo: () -> Void

  var body: some View {
    HStack(spacing: Space.ten) {
      Avatar(bot, state: .waiting, size: Size.Avatar.inbox)
      Text(exactly: "\(NeedWords.whole(card)) Not now.").font(Letters.message)
        .foregroundStyle(Tint.text2).lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
      WordButton("Undo", .ink, id: "inbox.undo", action: undo)
    }
    .padding(.horizontal, Space.page).frame(minHeight: Size.row)
  }
}

/// What was asked before, and how that ended.
struct EarlierNeed<End: View>: View {
  let card: CardRecord
  let bot: BotFace
  let now: Date
  @ViewBuilder let end: End

  var body: some View {
    ListRow(Text(verbatim: NeedWords.whole(card)).exactly(), line: Text(verbatim: ending)) {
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
