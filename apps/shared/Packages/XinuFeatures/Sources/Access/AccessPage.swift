import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// What bots may do without asking: for every bot, or for one of them. It is turned on with a signature and taken back
/// with one tap.
struct AccessPage: View {
  let bot: Slug?
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void

  private var access: AccessModel { roster.access }
  private var face: BotFace? { bot.flatMap { roster.entry($0)?.face } }
  private var isFull: Bool { access.isFull(bot) }

  var body: some View {
    SidePage("Full access", id: "access") {
      AccessContent(bot: bot, roster: roster, stage: stage, go: go, act: act)
    } buttons: {
      buttons
    }
    // The sheet is closed again, so what was signed may hold now. Or the Mac is back.
    .task(id: Moment(signing: stage.signing?.id, isLive: roster.workspace.link.isLive)) {
      await access.load()
    }
  }

  private struct Moment: Equatable {
    let signing: SigningItem.ID?
    let isLive: Bool
  }

  // MARK: Acts

  @ViewBuilder private var buttons: some View {
    if access.rules != nil {
      if isFull {
        if access.hasNews(bot) {
          Pill("See what is new", size: .large, id: "access.news") {
            // The older choice may be that of every bot.
            ask { try await access.turnOn(bot.flatMap { access.isOwn($0) ? $0 : nil }) }
          }
        }
        Pill("Ask first again", .pale, size: .large, id: "access.off") {
          ask { try await access.askFirst(bot) }
        }
      } else if access.manifest != nil {
        Pill(size: .large, id: "access.on") {
          ask { try await access.turnOn(bot) }
        } words: {
          Text(face.map { "Turn on for \($0.name)" } ?? "Turn on full access")
        }
      }
      // It needs no signature, and nobody has to turn full access on first to say so.
      if bot == nil, !isFull, access.canAskFirst {
        Pill("Always ask first", .pale, size: .large, id: "access.ask_first") {
          ask { try await access.askFirst(nil) }
        }
      }
    }
  }

  private func ask(_ change: @escaping @MainActor () async throws -> OwnerBody?) {
    act { try await change().map(SigningRequest.owner) }
  }

  private func act(_ change: @escaping @MainActor () async throws -> SigningRequest?) {
    Task {
      do {
        if let request = try await change() { await stage.perform(.sign(request), card: nil) }
      } catch { stage.problem = error is StillOn ? StillOn.words : Words.problem(error) }
    }
  }
}

/// What holds now, and what can be said otherwise in the same words.
struct AccessContent: View {
  let bot: Slug?
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  let act: (@escaping @MainActor () async throws -> SigningRequest?) -> Void

  private var access: AccessModel { roster.access }
  private var face: BotFace? { bot.flatMap { roster.entry($0)?.face } }
  private var isFull: Bool { access.isFull(bot) }
  private var waits: Bool { access.waitsForMode(bot) }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Hero(
        face ?? roster.pinned.first?.face ?? .app, state: isFull && !waits ? .done : .idle,
        title: title,
        line: line)
      if access.rules != nil {
        if let bot { follows(bot) }
        if isFull { people } else if access.manifest != nil { offer }
        if bot == nil, !access.own.isEmpty { ownChoices }
        SharesView(
          bot: bot, access: access,
          bots: roster.faces, now: roster.workspace.now(), renewal: roster.renewal, stage: stage,
          go: go, act: act)
        QuietAction(to: Text("All the rules"), id: "access.rules") { go(.rules(bot)) }
          .padding(.horizontal, Space.page).padding(.top, Space.l)
        always
      }
    }
  }

  private func ask(_ change: @escaping @MainActor () async throws -> OwnerBody?) {
    act { try await change().map(SigningRequest.owner) }
  }

  // MARK: What holds

  /// Nobody chose for this bot, nor for every bot. Its mode decides then, which may well be to work without asking.
  private var isUnchosen: Bool {
    !access.hasChosen && (bot.map { !access.isOwn($0) } ?? true)
  }

  private var title: Text {
    guard access.rules != nil else {
      return Text(access.isOutOfReach ? "Not known right now" : "One moment")
    }
    if let bot {
      let name = face?.name ?? Words.space(bot)
      if waits { return Text("\(name) only looks things up") }
      if isUnchosen { return Text("What may \(name) do?") }
      return isFull ? Text("\(name) works without asking") : Text("\(name) asks first")
    }
    if isFull { return Text("Bots work without asking") }
    return isUnchosen ? Text("What may bots do?") : Text("Bots ask first")
  }

  private var line: Text? {
    guard access.rules != nil else {
      return access.isOutOfReach ? LinkWords(roster.workspace).map { Text($0.title) } : nil
    }
    if waits {
      return Text("Full access is on, and counts once you give this bot another mode.")
    }
    if isFull {
      let holds: LocalizedStringKey =
        access.hasNews(bot)
        ? "This version can do more. What is new asks until you turn it on."
        : "Most work on your own things needs no question, also when you are away."
      return bot == nil ? andWhoOnlyLooks(Text(holds)) : Text(holds)
    }
    if access.isOfOtherVersion(bot) {
      return Text("You turned it on in another version. Here it does not count.")
    }
    if bot == nil, access.own.contains(where: { access.isFull($0) }) {
      return Text("Some work without asking. They stand below.")
    }
    if isUnchosen, bot == nil || access.manifest != nil {
      return bot == nil
        ? Text("You have not chosen yet. Until then each bot does as you set it up.")
        : Text("You have not chosen yet. Until then it does as you set it up.")
    }
    return access.manifest == nil
      ? Text("Full access comes with a newer version of Xinu Host.")
      : Text(
        "Changes to your things ask first, except small ones that Undo takes back and those you signed a permission for."
      )
  }

  /// What is said of every bot is not so for those whose own mode is to only look things up. They are named with it.
  private func andWhoOnlyLooks(_ said: Text) -> Text {
    let names = access.onlyReading.map { SharesView.name(of: $0, in: roster.faces) }
    guard !names.isEmpty else { return said }
    return Text(
      "\(said) It changes nothing for \(names.formatted(.list(type: .and))), set to only look things up."
    )
  }

  private func follows(_ bot: Slug) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      choice(of: bot)
      if access.isOwn(bot) {
        // R-536: what was chosen for a name does not go to the next bot that has it.
        Text("If you remove this bot, the next one with its name asks first until you choose.")
          .font(Letters.small).foregroundStyle(Tint.text2).accessibilityIdentifier("access.name")
      }
    }
    .padding(.horizontal, Space.page).padding(.top, Space.xl)
  }

  private func choice(of bot: Slug) -> some View {
    Sentence {
      Text(verbatim: face?.name ?? bot).font(Letters.lead.medium).foregroundStyle(Tint.ink)
      InlinePill(
        !access.isOwn(bot)
          ? "does as every bot" : isFull ? "has full access" : "always asks first",
        id: "access.own"
      ) {
        if access.isOwn(bot) {
          Button("does as every bot") { ask { try await access.followEvery(bot) } }
        }
        if !isFull || !access.isOwn(bot), access.manifest != nil {
          Button("has full access") { ask { try await access.turnOn(bot) } }
        }
        if isFull || !access.isOwn(bot) {
          Button("always asks first") { ask { try await access.askFirst(bot) } }
        }
      }
    }
  }

  // MARK: Messages

  private var people: some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("Messages your bots write")
      VStack(alignment: .leading, spacing: 0) {
        ForEach(PeopleKind.shown, id: \.self) { kind in
          let sends = access.sends(to: kind)
          Sentence {
            Text(Self.words(kind)).font(Letters.message).foregroundStyle(Tint.ink)
            InlinePill(sends ? "send" : "show me first", id: "access.\(kind.key)") {
              Button(sends ? "show me first" : "send") {
                ask { try await access.set(kind, sends: !sends) }
              }
            }
          }
        }
      }
      .padding(.horizontal, Space.page)
      note
    }
    .padding(.top, Space.m)
  }

  @ViewBuilder private var note: some View {
    let words: String? =
      switch (access.reaches, bot == nil) {
      case (true, true): nil
      case (true, false): "This holds for every bot."
      // What stands above would else promise more than there is.
      case (false, _): RuleWords.noMessages
      }
    if let words {
      Text(verbatim: words).font(Letters.small).foregroundStyle(Tint.text2)
        .padding(.horizontal, Space.page).padding(.top, Space.xs)
    }
  }

  private static func words(_ kind: PeopleKind) -> LocalizedStringKey {
    switch kind {
    case .known: "To people you have written to:"
    case .wroteFirst: "To people who wrote first:"
    case .new: "To new people:"
    case .group: "To groups and lists:"
    case .everybody: "Anything public:"
    case .site: "To sites and services:"
    }
  }

  private var ownChoices: some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("With a choice of their own")
      ForEach(access.own.compactMap { roster.entry($0) }) { entry in
        Button {
          go(.access(entry.id))
        } label: {
          ListRow(
            Text(verbatim: entry.face.name),
            line: Text(
              access.waitsForMode(entry.id)
                ? "Only looks things up" : access.isFull(entry.id) ? "Full access" : "Asks first")
          ) {
            Avatar(entry.face, size: Size.Avatar.list)
          }
        }
        .buttonStyle(RowStyle()).accessibilityIdentifier("access.bot.\(entry.id)")
      }
    }
    .padding(.top, Space.m)
  }

  private var offer: some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("With full access")
      offered
        .font(Letters.second).foregroundStyle(Tint.text2)
        .padding(.horizontal, Space.page)
    }
    .padding(.top, Space.m)
  }

  private var offered: Text {
    if let bot, access.onlyReads(bot) {
      return Text(
        "This bot is set to only look things up, so full access changes nothing until you give it another mode."
      )
    }
    let said = Text(
      access.reaches
        ? "Most work on your own things needs no question, also when you are away. Full access itself sends mail only to people you have written to. You sign once, and one tap takes it back."
        : "Most work on your own things needs no question, also when you are away. Full access itself sends nothing to other people. You sign once, and one tap takes it back."
    )
    return bot == nil ? andWhoOnlyLooks(said) : said
  }

  /// What asks and what is off stand apart: a yes answers the first and nothing answers the second.
  private var always: some View {
    VStack(alignment: .leading, spacing: 0) {
      RuleGroup(
        "Still asks with full access", RuleWords.besideFullAccess, RuleWords.withFullAccess)
      RuleGroup("After text from outside", RuleWords.outside)
      RuleGroup("Stays off", RuleWords.offNote, RuleWords.off, isOff: true)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("access.always")
  }
}
