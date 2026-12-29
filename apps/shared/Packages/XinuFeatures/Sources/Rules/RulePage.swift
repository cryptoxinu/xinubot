import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// The one rule that asked: what it does now, and what the owner can choose instead. Opening it changes nothing.
struct RulePage: View {
  let ask: RuleAsk
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: RulesModel

  init(_ ask: RuleAsk, roster: RosterModel, stage: Stage, go: @escaping (Place) -> Void) {
    self.ask = ask
    self.roster = roster
    self.stage = stage
    self.go = go
    let bot: Slug? = if case .rule(let rule) = ask { rule.bot } else { nil }
    _model = State(
      initialValue: RulesModel(
        bot, workspace: roster.workspace, access: roster.access, stage: stage))
  }

  private var workspace: Workspace { roster.workspace }
  private var name: String? { model.bot.map { roster.entry($0)?.face.name ?? Words.space($0) } }

  var body: some View {
    SidePage("This rule", id: "rule") {
      VStack(alignment: .leading, spacing: Space.l) {
        switch ask {
        case .rule(let rule):
          ForEach(Array(rule.ids.enumerated()), id: \.offset) { _, id in one(id, rule) }
        case .grant(let id): grant(id)
        // The limits have a page of their own, which `PlaceView` opens.
        case .limit: EmptyView()
        }
        QuietAction(to: Text("All the rules"), id: "rule.all") { go(.rules(model.bot)) }
          .padding(.horizontal, Space.page)
      }
      .padding(.top, Space.l)
    } buttons: {
    }
    .rereads(workspace, stage, on: workspace.news.rules) { await model.read() }
  }

  private var isShut: Bool { model.isBusy || !workspace.link.isLive }

  @ViewBuilder private func one(_ id: String, _ rule: RuleAsk.Rule) -> some View {
    let kind = RuleKind(id)
    VStack(alignment: .leading, spacing: Space.m) {
      VStack(alignment: .leading, spacing: Space.xs) {
        Text(verbatim: RuleWords.title(id, bot: name)).titleLetters().foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
        if let act = rule.act {
          Text(MarkedText.attributed("It asked for this: \(RuleWords.act(act))")).exactly()
            .font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
      .fixedSize(horizontal: false, vertical: true).padding(.horizontal, Space.page)
      if model.rules == nil, !isFixed(kind) {
        if model.access.isOutOfReach {
          note("What holds now stands on your Mac, and it cannot be reached.")
        } else {
          ComingRows("The rule is on its way")
        }
      } else {
        Group { choices(kind, rule, id) }.disabled(isShut)
        if !workspace.link.isLive, !isFixed(kind) {
          note("To change it, your Mac has to be reached.")
        }
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("rule.\(id)")
  }

  private func isFixed(_ kind: RuleKind) -> Bool { if case .fixed = kind { true } else { false } }

  @ViewBuilder private func choices(_ kind: RuleKind, _ rule: RuleAsk.Rule, _ id: String)
    -> some View
  {
    switch kind {
    case .rights:
      if let bot = model.bot {
        BotRights(model: model, bot: bot, name: name ?? bot, isFirst: nil, isShort: true)
        exactly(rule)
        lead("What else \(name ?? bot) may do", id: "rule.bot") { go(.rules(bot)) }
      }
    case .setting:
      let set = model.settings(for: rule)
      if set.isEmpty, rule.tool == nil {
        note("You have taken this back since. It goes as the bot usually does.")
      }
      ForEach(set) { SettingRow(item: $0, model: model) }
      if let tool = rule.tool {
        note("When the service changes this tool, it stays off until you allow it again.")
        lead("Open the connection", id: "rule.connection") {
          go(.surface(ConnectionsSurface.route(to: tool)))
        }
      }
    case .search: search(rule)
    case .access:
      note(
        RuleWords.access(
          id, isFull: model.access.isFull(model.bot), reaches: model.access.reaches))
      lead("Full access", id: "rule.access") { go(.access(model.bot)) }
    case .shares:
      note(Self.reach(id))
      shares(of: model.bot, act: rule.act)
      lead("Allow something for good", id: "rule.allow") { go(.allow(model.bot)) }
    case .count:
      RepliesSentence(model: model)
        .font(Letters.message).foregroundStyle(Tint.ink).padding(.horizontal, Space.page)
    case .refusal:
      let mine = model.denials.filter { "denial.\($0.id)" == id }
      if mine.isEmpty { note("You have taken this back since. The bot may ask again.") }
      DenialRows(denials: mine, model: model, roster: roster)
    case .fixed(let why):
      note(why)
      note("There is nothing to choose here.")
    }
  }

  /// The act alone, whatever the bot does with everything else.
  @ViewBuilder private func exactly(_ rule: RuleAsk.Rule) -> some View {
    if let act = rule.act, let bot = rule.bot, let space = rule.space {
      let set = model.settings(for: rule)
      if set.isEmpty {
        SettingRow(
          item: Rules.Item(
            kind: "thing_setting", key: "\(bot)/\(space)/\(act)", value: .null,
            words: "Only this, in \(Words.space(space))"),
          model: model)
      }
      ForEach(set) { SettingRow(item: $0, model: model) }
    }
  }

  @ViewBuilder private func search(_ rule: RuleAsk.Rule) -> some View {
    if let space = rule.space {
      Sentence {
        Text(verbatim: "Words from \(Words.space(space))")
        InlinePill(RuleWords.search(model.staysHere(space)), id: "rule.here") {
          let stays = !model.staysHere(space)
          Button(RuleWords.search(stays)) {
            Task { await model.change("thing_setting", "local_only.\(space)", .bool(stays)) }
          }
        }
      }
      .font(Letters.lead).foregroundStyle(Tint.ink).padding(.horizontal, Space.page)
    }
  }

  private static func reach(_ id: String) -> String {
    switch id {
    case "tight.untrusted":
      "What a bot reads outside could try to steer it, so it asks then. A permission can cover that, for one person, site or account."
    case "tight.disclosure":
      "Something private could leave with this, so it asks. A permission can cover that, for one person, site or account."
    case "grant.limit":
      "You allowed this, and it was done as often as that allows. It asks until the time for it has passed."
    default: "Nothing but a permission of its own lets this go without asking."
    }
  }

  // MARK: Permissions

  @ViewBuilder private func grant(_ id: String) -> some View {
    if let rules = model.rules {
      if model.access.grants(of: nil).contains(where: { $0.id == id }) {
        shares(of: nil, only: id)
      } else if (rules.grants ?? []).contains(where: { $0.id == id }) {
        note("This device cannot show what this permission allows. Look at it on another one.")
      } else {
        note("This permission is no longer there. The bot asks.")
      }
    } else {
      ComingRows("The permission is on its way")
    }
  }

  private func shares(of bot: Slug?, only id: String? = nil, act: String? = nil) -> some View {
    SharesView(
      bot: bot, access: model.access, bots: roster.faces, now: workspace.now(),
      renewal: roster.renewal,
      only: { grant in
        if let id { return grant.id == id }
        guard let act, let body = grant.body else { return true }
        return "\(body.tool).\(body.operation)" == act
      }, stage: stage, go: go, act: model.act)
  }

  // MARK: Parts

  private func note(_ words: String) -> some View {
    Text(verbatim: words).font(Letters.message).foregroundStyle(Tint.ink)
      .fixedSize(horizontal: false, vertical: true).padding(.horizontal, Space.page)
  }

  private func lead(_ words: String, id: String, open: @escaping () -> Void) -> some View {
    QuietAction(to: Text(verbatim: words), id: id, action: open)
      .padding(.horizontal, Space.page)
  }
}
