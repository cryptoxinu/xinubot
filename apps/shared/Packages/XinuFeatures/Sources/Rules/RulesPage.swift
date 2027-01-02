import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Every rule of the owner's, for all bots or for one: what it does, and what can be chosen instead.
struct RulesPage: View {
  let bot: Slug?
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: RulesModel

  init(bot: Slug?, roster: RosterModel, stage: Stage, go: @escaping (Place) -> Void) {
    self.bot = bot
    self.roster = roster
    self.stage = stage
    self.go = go
    _model = State(
      initialValue: RulesModel(
        bot, workspace: roster.workspace, access: roster.access, stage: stage))
  }

  private var workspace: Workspace { roster.workspace }
  private var name: String? { bot.map { roster.entry($0)?.face.name ?? Words.space($0) } }

  var body: some View {
    SidePage("Rules", id: "rules") {
      VStack(alignment: .leading, spacing: 0) {
        HeroWords(
          title: name.map { Text("What \($0) may do") } ?? Text("Your rules"),
          line: Text("Whatever lets a bot do more holds only once you signed it.")
        )
        .frame(maxWidth: .infinity).padding(.horizontal, Space.page)
        if let rules = model.rules { all(rules) } else { missing }
      }
      .padding(.top, Space.l)
    } buttons: {
      if model.rules != nil {
        Pill("Allow something for good", .pale, size: .large, id: "rules.allow") { go(.allow(bot)) }
      }
    }
    .rereads(workspace, stage, on: workspace.news.rules) { await model.read() }
  }

  @ViewBuilder private var missing: some View {
    if model.access.isOutOfReach {
      Text("Your rules stand on your Mac, and it cannot be reached.")
        .font(Letters.second).foregroundStyle(Tint.text2)
        .padding(.horizontal, Space.page).padding(.top, Space.l)
    } else {
      ComingRows("Your rules are on their way").padding(.top, Space.l)
    }
  }

  @ViewBuilder private func all(_ rules: Rules) -> some View {
    if !workspace.link.isLive {
      Text("To change one, your Mac has to be reached.").font(Letters.second)
        .foregroundStyle(Tint.text2).padding(.horizontal, Space.page).padding(.top, Space.l)
        .accessibilityIdentifier("rules.offline")
    }
    if !rules.pending.isEmpty {
      lead(
        "checkmark.shield", Text("^[\(rules.pending.count) change](inflect: true) waiting"),
        "Nothing changes before you sign.", id: "rules.waiting"
      ) { go(.waiting) }
      .padding(.top, Space.l)
    }
    Group {
      if let bot {
        BotRights(
          model: model, bot: bot, name: name ?? bot, isFirst: roster.entry(bot)?.bot.primary)
      } else {
        bots
      }
      if !model.settings.isEmpty {
        GroupLabel("Set for single things")
        ForEach(model.settings) { SettingRow(item: $0, model: model) }
      }
      if bot == nil { General(model: model, spaces: spaces) }
      DenialRows(denials: model.denials, model: model, roster: roster)
    }
    .disabled(model.isBusy || !workspace.link.isLive)
    SharesView(
      bot: bot, access: model.access, bots: roster.faces, now: workspace.now(),
      renewal: roster.renewal, stage: stage, go: go, act: model.act)
    if bot == nil {
      elsewhere
      texts
    }
    always
  }

  private var spaces: [Slug] {
    Array(Set((roster.pinned + roster.others + roster.hidden).flatMap(\.bot.spaces))).sorted()
  }

  // MARK: The bots

  private var bots: some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("What each bot may do")
      ForEach(roster.pinned + roster.others + roster.hidden) { entry in
        Button {
          go(.rules(entry.id))
        } label: {
          ListRow(
            Text(verbatim: entry.face.name),
            line: Text(
              verbatim: "For \(entry.bot.spaces.map(Words.space).formatted(.list(type: .and)))")
          ) {
            Avatar(entry.face, size: Size.Avatar.list)
          }
        }
        .buttonStyle(RowStyle()).accessibilityIdentifier("rules.bot.\(entry.id)")
      }
    }
  }

  // MARK: Rules with a page of their own

  private var elsewhere: some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("On pages of their own")
      lead(
        "hand.raised", Text("Full access"), "And whom your bots may write to", id: "rules.access"
      ) { go(.access(nil)) }
      lead("dollarsign.circle", Text("Limits"), limits, id: "rules.limits") { go(.limits) }
      ForEach(model.items("provider_entry")) { entry in
        lead(
          "sparkles", Text(MarkedText.attributed(entry.words ?? entry.key)),
          entry.counts ? nil : RuleWords.why(notCounting: entry.why), id: "rules.provider",
          isLong: true
        ) { go(.surface(SignInsSurface.list)) }
      }
      lead(
        "link", Text("Connections"), "Accounts, and what is read there", id: "rules.connections"
      ) { go(.surface(SurfaceRoute(surface: ConnectionsSurface.id))) }
    }
  }

  private var limits: String {
    let all = model.items("limit")
    return all.first { $0.key == "month" }?.words ?? "What your bots may spend"
  }

  private func lead(
    _ symbol: String, _ title: Text, _ line: String?, id: String, isLong: Bool = false,
    open: @escaping () -> Void
  ) -> some View {
    Button(action: open) {
      if isLong {
        TileRow(symbol, title: title, line: line.map { Text(verbatim: $0) })
          .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
      } else {
        ListRow(title, line: line.map { Text(verbatim: $0) }) { Tile(symbol) }
      }
    }
    .buttonStyle(RowStyle()).accessibilityIdentifier(id)
  }

  /// Rules in words of the owner's. They are read by the bots and can only be changed where they were written.
  @ViewBuilder private var texts: some View {
    let texts = model.items("text_rule")
    if !texts.isEmpty {
      GroupLabel("In your own words")
      ForEach(texts) { rule in
        VStack(alignment: .leading, spacing: Space.xs) {
          Text(MarkedText.attributed(rule.words ?? rule.key)).exactly().font(Letters.message)
            .foregroundStyle(Tint.ink)
          Text(
            rule.counts
              ? "Your bots follow this. To change it, tell one of them."
              : RuleWords.why(notCounting: rule.why)
          )
          .font(Letters.small).foregroundStyle(Tint.text2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.page).padding(.vertical, Space.s)
        .accessibilityElement(children: .combine).accessibilityIdentifier("rules.text")
      }
    }
  }

  private var always: some View {
    VStack(alignment: .leading, spacing: 0) {
      RuleGroup("Always asks you", RuleWords.eachTimeNote, RuleWords.eachTime)
      RuleGroup(
        "Asks without a permission", RuleWords.unlessSignedNote(reaches: model.access.reaches),
        RuleWords.unlessSigned)
      RuleGroup("After text from outside", RuleWords.outside)
      RuleGroup("Stays off", RuleWords.offNote, RuleWords.off, isOff: true)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("rules.always")
  }
}

/// What the owner cannot change on the page it stands on. What asks has another sign than what no bot does.
struct RuleGroup: View {
  private let title: LocalizedStringKey
  private let note: String
  private let lines: [String]
  private let isOff: Bool

  init(_ title: LocalizedStringKey, _ note: String, _ lines: [String] = [], isOff: Bool = false) {
    (self.title, self.note, self.lines, self.isOff) = (title, note, lines, isOff)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      GroupLabel(title).padding(.horizontal, -Space.page)
      Text(verbatim: note).font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
      ForEach(lines, id: \.self) { line in
        Label(line, systemImage: isOff ? "lock" : "hand.raised").font(Letters.second)
          .foregroundStyle(Tint.ink).fixedSize(horizontal: false, vertical: true)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page).padding(.top, Space.m)
  }
}

/// How far one bot goes by itself, where it works, and what it may use.
struct BotRights: View {
  let model: RulesModel
  let bot: Slug
  let name: String
  /// The bot that the owner talks to first.
  let isFirst: Bool?
  /// Only how far it goes, for the page of one rule.
  var isShort = false

  var body: some View {
    if let rights = model.rights {
      VStack(alignment: .leading, spacing: Space.s) {
        Sentence {
          Text(verbatim: name).font(Letters.lead.medium).foregroundStyle(Tint.ink)
          InlinePill(RuleWords.mode(rights.mode), id: "rules.mode") {
            ForEach(RuleWords.modes.filter { $0 != rights.mode }, id: \.self) { mode in
              Button(RuleWords.mode(mode)) { change("mode", .string(mode)) }
            }
          }
        }
        if !isShort {
          Sentence {
            Text("It works for").font(Letters.message).foregroundStyle(Tint.ink)
            InlinePill(Self.list(rights.spaces), id: "rules.spaces") {
              ForEach(Self.spaces.filter { $0 != rights.spaces }, id: \.self) { spaces in
                Button(Self.list(spaces)) { change("spaces", .array(spaces.map(JSONValue.string))) }
              }
            }
          }
          Text(verbatim: Self.tools(rights)).font(Letters.second).foregroundStyle(Tint.text2)
            .accessibilityIdentifier("rules.tools")
          mailbox(rights)
          first
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.page).padding(.top, Space.xl)
    }
  }

  /// A mailbox that the owner made for the bot. It reads what comes from the addresses that they name, and does nothing with
  /// it before they say so. None of it is their own mail.
  @ViewBuilder private func mailbox(_ rights: BotDetail.Rights) -> some View {
    let own = model.ownMailboxes
    let free = model.freeMailboxes(in: rights.spaces)
    if !own.isEmpty || !free.isEmpty {
      Sentence {
        Text("Its own mailbox is").font(Letters.message).foregroundStyle(Tint.ink)
        InlinePill(
          own.isEmpty ? "none" : own.map(\.name).joined(separator: ", "), id: "rules.mailbox"
        ) {
          ForEach(own) { box in
            Button("Not \(box.name) any more") { give(box, nil) }
          }
          ForEach(free) { choice(of: $0) }
        }
      }
      ForEach(own) { box in
        if let owner = model.owner(of: box) { senders(box, owner, isOnly: own.count == 1) }
      }
    }
  }

  /// One signature says both: whose it is, and from where only the owner writes.
  @ViewBuilder private func choice(of box: RulesModel.Mailbox) -> some View {
    let addresses = model.addresses(for: box)
    let nobody = RulesModel.Owner(bot: bot, from: [])
    if addresses.isEmpty {
      Button(box.name) { give(box, nobody) }
    } else {
      Menu(box.name) {
        ForEach(addresses, id: \.self) { address in
          Button("Only I write from \(address)") { give(box, nobody.turning(address)) }
        }
        Button("Name an address later") { give(box, nobody) }
      }
    }
  }

  @ViewBuilder private func senders(
    _ box: RulesModel.Mailbox, _ owner: RulesModel.Owner, isOnly: Bool
  ) -> some View {
    let addresses = model.addresses(for: box)
    if !addresses.isEmpty {
      Sentence {
        Text(verbatim: isOnly ? "It reads mail from" : "In \(box.name) it reads mail from")
          .font(Letters.message).foregroundStyle(Tint.ink)
        InlinePill(
          owner.from.isEmpty ? "no address yet" : owner.from.joined(separator: ", "),
          id: "rules.mailbox.from"
        ) {
          ForEach(addresses, id: \.self) { address in
            Button(
              owner.from.contains(address)
                ? "No longer from \(address)" : "Only I write from \(address)"
            ) { give(box, owner.turning(address)) }
          }
        }
      }
    }
    Text(
      addresses.isEmpty
        ? "Connect the mailbox you write from, then name its address here."
        : "Name only an address from which nobody else writes. No mail is an order: it tells you what it could do."
    )
    .font(Letters.second).foregroundStyle(Tint.text2)
  }

  private func give(_ box: RulesModel.Mailbox, _ owner: RulesModel.Owner?) {
    Task { await model.change("thing_setting", box.key, owner?.value ?? .null) }
  }

  @ViewBuilder private var first: some View {
    if isFirst == true {
      Text("You talk to this bot first.").font(Letters.second).foregroundStyle(Tint.text2)
    } else if isFirst == false {
      WordButton("Talk to this bot first", .ink, id: "rules.first") {
        change("primary", .bool(true))
      }
    }
  }

  private func change(_ right: String, _ value: JSONValue) {
    Task { await model.change(right: right, value) }
  }

  private static let spaces: [[Slug]] = [["personal"], ["work"], ["personal", "work"]]
  private static func list(_ spaces: [Slug]) -> String {
    spaces.map(Words.space).formatted(.list(type: .and).locale(Locale(identifier: "en_GB")))
  }

  static func tools(_ rights: BotDetail.Rights) -> String {
    guard let allow = rights.allow else {
      return "It may use every tool that changes something, and its rules decide when it asks."
    }
    if allow.isEmpty { return "It has no tool that changes something outside this Mac." }
    let names = allow.map { RuleWords.act($0.contains(".") ? $0 : "\($0).*") }
    return "What it may do outside this Mac: \(names.joined(separator: ", "))."
  }
}

/// What the owner set for one act: what it does now, and what it can do instead.
struct SettingRow: View {
  let item: Rules.Item
  let model: RulesModel

  var body: some View {
    let parts = RuleWords.parts(of: item.key)
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(MarkedText.attributed(item.words ?? item.key)).exactly()
        .font(Letters.message.medium).foregroundStyle(Tint.ink)
      if !item.counts {
        Text(verbatim: RuleWords.why(notCounting: item.why)).font(Letters.small)
          .foregroundStyle(Tint.text2)
      }
      Sentence {
        Text(
          verbatim: ConnectorKey(item.key).map { RuleWords.act($0.key, "call") }
            ?? RuleWords.act(parts?.act ?? item.key))
        InlinePill(RuleWords.setting(chosen), id: "rules.set.\(item.key)") {
          ForEach(choices, id: \.self) { choice in
            Button(RuleWords.setting(choice)) {
              let value = RuleWords.value(of: item, choosing: choice)
              Task { await model.change(item.kind, item.key, value) }
            }
          }
        }
      }
      .font(Letters.second).foregroundStyle(Tint.ink)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page).padding(.vertical, Space.s)
    .accessibilityElement(children: .contain)
  }

  private var chosen: JSONValue { RuleWords.chosen(in: item) }

  /// One that no longer counts can be chosen again, which signs it.
  private var choices: [JSONValue] {
    let others = RuleWords.settings.filter { $0 != chosen }
    return item.counts ? others : others + [chosen]
  }
}

/// Rules that are of no single act: the time to call something back, what stays here, and which device approves.
private struct General: View {
  let model: RulesModel
  let spaces: [Slug]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      GroupLabel("For everything").padding(.horizontal, -Space.page)
      Sentence {
        Text("What is sent waits")
        InlinePill(Self.seconds(model.undoSeconds), id: "rules.undo") {
          ForEach(RulesModel.undoChoices.filter { $0 != model.undoSeconds }, id: \.self) { n in
            Button(Self.seconds(n)) { set("undo_seconds", .integer(Int64(n))) }
          }
        }
        Text("so that you can call it back.")
      }
      RepliesSentence(model: model)
      Sentence {
        Text("What goes to others without your OK")
        InlinePill(RuleWords.look(model.looksTwice), id: "rules.look") {
          Button(RuleWords.look(!model.looksTwice)) {
            set("second_look", model.looksTwice ? .null : .bool(true))
          }
        }
      }
      ForEach(spaces, id: \.self) { space in
        let stays = model.staysHere(space)
        Sentence {
          Text(verbatim: "Words from \(Words.space(space))")
          InlinePill(RuleWords.search(stays), id: "rules.here.\(space)") {
            Button(RuleWords.search(!stays)) { set("local_only.\(space)", .bool(!stays)) }
          }
        }
      }
      if let host = model.rules?.hostApproval {
        Sentence {
          Text("Your signature comes from")
          InlinePill(
            host ? "your devices or this Mac" : "your devices, not from this Mac",
            id: "rules.host"
          ) {
            Button(host ? "your devices, not from this Mac" : "your devices or this Mac") {
              set("mac_approval_on_host", host ? .null : .string("allow"))
            }
          }
        }
      }
    }
    .font(Letters.message).foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.page)
  }

  private func set(_ key: String, _ value: JSONValue) {
    Task { await model.change("thing_setting", key, value) }
  }

  private static func seconds(_ n: Int) -> String {
    n == 0 ? "not at all" : n == 1 ? "1 second" : "\(n) seconds"
  }
}

/// How many messages a day go out by the rules alone. What the owner signed for by itself has limits of its own.
struct RepliesSentence: View {
  let model: RulesModel

  var body: some View {
    Sentence {
      Text("By your rules alone")
      InlinePill(RuleWords.messages(model.repliesPerDay), id: "rules.replies") {
        ForEach(RulesModel.replyChoices.filter { $0 != model.repliesPerDay }, id: \.self) { n in
          Button(RuleWords.messages(n)) {
            Task { await model.change("thing_setting", RulesModel.replies, .integer(Int64(n))) }
          }
        }
      }
      Text("a day may go out unshown.")
    }
  }
}

/// What the owner refused for good. Taking one back is signed, for the bot may ask again then.
struct DenialRows: View {
  let denials: [Rules.Denial]
  let model: RulesModel
  let roster: RosterModel

  var body: some View {
    if !denials.isEmpty {
      GroupLabel("Never")
      ForEach(denials) { denial in
        VStack(alignment: .leading, spacing: Space.xs) {
          Text(MarkedText.attributed(RuleWords.act(denial.tool, denial.operation))).exactly()
            .font(Letters.message.medium).foregroundStyle(Tint.ink)
          Text(MarkedText.attributed("\(who(denial)), \(RuleWords.subject(denial))")).exactly()
            .font(Letters.second).foregroundStyle(Tint.text2)
          WordButton("May ask again", id: "rules.never.\(denial.id)") {
            Task { await model.change("denial", denial.id, .null) }
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.page).padding(.vertical, Space.s)
        .accessibilityElement(children: .contain)
      }
    }
  }

  private func who(_ denial: Rules.Denial) -> String {
    denial.bot.map { roster.entry($0)?.face.name ?? $0 } ?? "Every bot"
  }
}
