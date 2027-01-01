import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// The way to a new bot: pick one that knows its job or begin with none, give it a name, sign, and talk to it.
struct NewBotPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  /// The new bot takes the place of this page.
  let open: (Place) -> Void
  let go: (Place) -> Void
  @State private var starters = Reading<StartersAnswer>()
  @State private var model: NewBotModel
  @State private var choice: Choice?
  @State private var models: ModelPickerAnswer?

  private enum Choice: Equatable {
    case own
    case starter(StarterBot)

    var starter: StarterBot? { if case .starter(let bot) = self { bot } else { nil } }
  }

  init(
    workspace: Workspace, roster: RosterModel, stage: Stage, open: @escaping (Place) -> Void,
    go: @escaping (Place) -> Void
  ) {
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    self.open = open
    self.go = go
    _model = State(initialValue: NewBotModel(workspace))
  }

  var body: some View {
    Group { if let choice { maker(choice) } else { list } }
      .rereads(workspace, stage) {
        if starters.value == nil { await starters.read("/starters", of: workspace) }
      }
      .readsModels(for: .everyone, workspace, stage, into: $models)
      .onChange(of: stage.signing != nil) { _, isSigning in
        guard !isSigning else { return }
        Task { if let place = await model.finish() { open(place) } }
      }
  }

  // MARK: Where to begin

  private var list: some View {
    SidePage("New bot", id: "new_bot") {
      VStack(alignment: .leading, spacing: Space.s) {
        Text("Pick one that knows its job, or make your own.")
          .font(Letters.message).foregroundStyle(Tint.text2)
          .padding(.horizontal, Space.page).padding(.top, Space.l)
        found
      }
    } buttons: {
      Pill("Make your own", size: .large, id: "new_bot.own") { begin(.own) }
      Pill("Add a shared bot", .pale, size: .large, id: "new_bot.shared") { go(.addShared(nil)) }
    }
  }

  @ViewBuilder private var found: some View {
    if let all = starters.value?.starters {
      StarterRows(starters: all, bots: roster.faces) { begin(.starter($0)) }
    } else if !workspace.link.isLive {
      Text(
        "Your Mac cannot be reached. The bots to pick from are kept there, and show up when it is back."
      )
      .font(Letters.second).foregroundStyle(Tint.text2).padding(.horizontal, Space.page)
      .accessibilityIdentifier("new_bot.offline")
    } else if let problem = starters.problem {
      VStack(alignment: .leading, spacing: Space.s) {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
        QuietAction(.tryNow, id: "new_bot.again") {
          Task { await starters.read("/starters", of: workspace) }
        }
      }
      .padding(.horizontal, Space.page)
    } else {
      ComingRows("The bots to pick from are on their way")
    }
  }

  private func begin(_ new: Choice?) {
    model.forget()
    choice = new
  }

  // MARK: Its look, name and job

  private func maker(_ choice: Choice) -> some View {
    let starter = choice.starter
    return Maker(
      NewBotModel.wish(from: starter, bots: roster.faces), isNaming: starter != nil,
      role: starter?.role, suggestions: starter == nil ? Self.jobs : [], problem: model.problem,
      isBusy: model.isBusy || stage.signing != nil, isLive: workspace.link.isLive,
      workspace: workspace, models: models
    ) {
      begin(nil)
    } make: { wish in
      Task {
        // The owner may have gone back in the meantime.
        guard let body = await model.ask(for: wish, from: starter), self.choice == choice
        else { return }
        await stage.perform(.sign(.owner(body)), card: nil)
      }
    }
  }

  private static let jobs = [
    "Plan dinners for the week", "Remind me of birthdays", "Keep my reading list",
    "Compare prices before I buy",
  ]
}

struct StarterRows: View {
  let starters: [StarterBot]
  let bots: [BotFace]
  let pick: (StarterBot) -> Void

  var body: some View {
    VStack(spacing: 0) {
      ForEach(starters, id: \.slug) { bot in
        Button {
          pick(bot)
        } label: {
          StarterLabel(bot: bot, alreadyAdded: bots.contains { $0.slug == bot.slug })
        }
        .buttonStyle(RowStyle()).accessibilityIdentifier("new_bot.\(bot.slug)")
      }
    }
  }
}

private struct StarterLabel: View {
  let bot: StarterBot
  let alreadyAdded: Bool
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let large = textSize.isAccessibilitySize
    VStack(alignment: .leading, spacing: Space.xs) {
      HStack(spacing: large ? Space.s : Space.card) {
        Avatar(
          BotFace(slug: bot.slug, name: bot.name, shape: bot.look.shape, colour: bot.look.colour),
          size: Size.Avatar.row)
        VStack(alignment: .leading, spacing: 0) {
          HStack(spacing: Space.xs) {
            Text(verbatim: bot.name).font(Letters.message.medium).foregroundStyle(Tint.ink)
              .lineLimit(large ? nil : 1)
              .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.forward").font(Letters.chevron).foregroundStyle(Tint.faint)
              .dynamicTypeSize(...DynamicTypeSize.xxxLarge).accessibilityHidden(true)
          }
          if !large { details }
        }
      }
      if large { details }
    }
    .multilineTextAlignment(.leading)
    .padding(.horizontal, Space.page).padding(.vertical, large ? Space.l : Space.ten)
    .frame(minHeight: Size.row)
    .contentShape(.rect)
  }

  @ViewBuilder private var details: some View {
    Text(verbatim: bot.role).font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
    if alreadyAdded {
      Text("Already added. Make another").font(Letters.small.medium).foregroundStyle(Tint.ink)
        .padding(.top, Space.xs)
    }
  }
}
