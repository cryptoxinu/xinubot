import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Who a bot is: its name and what it is for, the texts that make it, its model, and the way out.
struct BotEditPage: View {
  let bot: Slug
  let workspace: Workspace
  let stage: Stage
  let go: (Place) -> Void
  @State private var editor: BotEditor
  @State private var choice = BotPictureChoice()
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(_ bot: Slug, workspace: Workspace, stage: Stage, go: @escaping (Place) -> Void) {
    self.bot = bot
    self.workspace = workspace
    self.stage = stage
    self.go = go
    _editor = State(initialValue: BotEditor(bot, workspace: workspace, stage: stage))
  }

  var body: some View {
    ScrollViewReader { scroll in
      SidePage("How it works", id: "bot.edit") {
        VStack(alignment: .leading, spacing: Space.xl) {
          if let end = editor.end {
            BotEnded(end: end, editor: editor, isLive: workspace.link.isLive)
          } else {
            FileRead(model: editor.settings, workspace: workspace) {
              BotPicturePicker(
                workspace: workspace, face: editor.face, size: Size.Avatar.page,
                picture: $editor.picture, choice: choice
              )
              .disabled(editor.settings.isBusy || editor.settings.conflict != nil)
              .frame(maxWidth: .infinity)
              who
              most
              texts
              if let model = editor.model { thinks(model) }
              if let agent = editor.agent { works(with: agent) }
              QuietAction(to: Text("What it may do"), id: "bot.edit.rules") { go(.rules(bot)) }
              HistoryLink(path: HomePath.bot(bot), go: go)
              BotLeave(editor: editor, isLive: workspace.link.isLive) {
                // It opens at the end of the page, below what is seen.
                withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
                  scroll.scrollTo(BotLeave.end, anchor: .bottom)
                }
              }
            }
          }
        }
        .padding(.horizontal, Space.page).padding(.top, Space.l)
      } buttons: {
        if editor.end == nil {
          if editor.hasName {
            FileSave(model: editor.settings, workspace: workspace)
              .disabled(choice.preparing)
          } else if editor.settings.file != nil {
            FootLine(Text("It needs a name."), isDanger: true, id: "bot.edit.no_name") {
              EmptyView()
            }
          }
        }
      }
    }
    .rereads(workspace, stage, on: workspace.news.rules) { await editor.read() }
  }

  private func heading(_ words: LocalizedStringKey) -> some View {
    Text(words).font(Letters.second.semibold).foregroundStyle(Tint.ink)
      .accessibilityAddTraits(.isHeader)
  }

  // MARK: Its settings

  private var who: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      heading("Its name")
      field("Name", "name", id: "bot.edit.name")
      heading("What it is for").padding(.top, Space.s)
      field("In one line", "role", id: "bot.edit.role")
    }
  }

  private func field(_ prompt: LocalizedStringKey, _ name: String, id: String) -> some View {
    TextField(
      prompt, text: Binding(get: { editor.text(name) }, set: { editor.set(name, $0) }),
      axis: .vertical
    )
    .font(Letters.message).entryLook().accessibilityLabel(Text(prompt)).accessibilityIdentifier(id)
  }

  private var most: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Sentence {
        Text("By itself it may send you").font(Letters.message).foregroundStyle(Tint.ink)
        InlinePill(editor.attention.words, id: "bot.edit.attention") {
          ForEach(Attention.allCases.filter { $0 != editor.attention }, id: \.self) { other in
            Button(other.words) { editor.set(other) }
          }
        }
      }
      Text("What needs your OK and reminders that you asked for always come.")
        .font(Letters.small).foregroundStyle(Tint.text2)
    }
  }

  // MARK: Its texts

  private var texts: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      heading("What it reads before each answer")
      ForEach(editor.texts) { text in
        Button {
          go(.file(text.path))
        } label: {
          ListRow(Text(verbatim: text.title), line: Text(verbatim: text.line)) {
            Tile("text.alignleft")
          }
        }
        .buttonStyle(RowStyle()).padding(.horizontal, -Space.page)
        .accessibilityIdentifier("bot.edit.text")
      }
    }
  }

  // MARK: Its model

  private func thinks(_ model: ModelChoice) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      CardHead(Text("Who thinks for it"), line: Text(MarkedText.attributed(model.resolved.why)))
      if let stronger = model.stronger {
        Text(MarkedText.attributed(BotEditWords.dearer(stronger))).font(Letters.second)
          .foregroundStyle(Tint.ink).accessibilityIdentifier("bot.edit.dearer")
      }
      if model.stronger != nil || model.isOwn {
        Acts {
          if model.isOwn {
            WordButton("Do as the other bots", .ink, id: "bot.edit.usual") {
              Task { await editor.takeUsual() }
            }
          }
        } main: {
          if model.stronger != nil {
            Pill("Use the stronger model", .pale, id: "bot.edit.stronger") {
              Task { await editor.takeStronger() }
            }
          }
        }
        .disabled(editor.isBusy || !workspace.link.isLive)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("bot.edit.model")
  }

  private func works(with agent: AgentWish) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      heading("Its agent")
      AgentPicks(wish: agent, models: editor.models) { new in Task { await editor.take(new) } }
        .disabled(editor.isBusy || !workspace.link.isLive)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("bot.edit.agent")
  }
}

/// Putting a bot away, or removing it for good. Each says first what goes and what stays.
private struct BotLeave: View {
  let editor: BotEditor
  let isLive: Bool
  /// Its question stands below what was there.
  let onAsk: () -> Void
  @State private var asks: Asks?
  @State private var keeps = true

  static let end = "bot.edit.end"

  private enum Asks { case archive, remove }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if !editor.canEnd {
        if editor.detail != nil {
          Text(
            "You talk to this bot first, so it stays. To put it away, make another bot the first."
          )
          .font(Letters.small).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("bot.edit.stays")
        }
      } else {
        switch asks {
        case nil:
          HStack(spacing: Space.xl) {
            WordButton("Archive", .ink, id: "bot.edit.archive") { asks = .archive }
            WordButton("Remove", .danger, id: "bot.edit.remove") { asks = .remove }
          }
          .frame(minHeight: Size.touch)
        case .archive: archive
        case .remove: remove
        }
      }
    }
    .disabled(editor.isBusy)
    .id(Self.end)
    // Once it has its height, or there would be nothing to go to.
    .onGeometryChange(for: CGFloat.self, of: \.size.height) { _ in if asks != nil { onAsk() } }
  }

  private var archive: some View {
    card("Archive \(editor.name)?") {
      Text(
        "It leaves your list and its automations stop. What it knows stays. You find it under Archived when you search your bots, and can bring it back."
      )
    } act: {
      Pill("Archive", id: "bot.edit.archive.yes") { Task { await editor.archive() } }
    }
  }

  private var remove: some View {
    card("Remove \(editor.name)?") {
      if let counts = editor.detail?.counts { Text(verbatim: BotEditWords.left(counts)) }
      Text("Its automations end and it is gone from your list. Your talks with it stay.")
      Toggle("Keep what it knew for the other bots of this space", isOn: $keeps)
        .foregroundStyle(Tint.ink).accessibilityIdentifier("bot.edit.remove.keep")
    } act: {
      Pill("Remove", .danger, id: "bot.edit.remove.yes") {
        Task { await editor.remove(keepKnowledge: keeps) }
      }
    }
  }

  private func card(
    _ title: String, @ViewBuilder says: () -> some View, @ViewBuilder act: () -> some View
  ) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Text(verbatim: title).font(Letters.message.semibold).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      says().font(Letters.second).foregroundStyle(Tint.text2)
      if !isLive {
        Text("This needs a connection to your Mac.").font(Letters.small)
          .foregroundStyle(Tint.text2)
      }
      Acts {
        WordButton("Cancel", id: "bot.edit.cancel") { asks = nil }
      } main: {
        act().disabled(!isLive)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain)
  }
}

/// What became of the bot. One that was put away comes back from here.
private struct BotEnded: View {
  let end: BotEditor.End
  let editor: BotEditor
  let isLive: Bool

  var body: some View {
    switch end {
    case .archived:
      VStack(spacing: Space.l) {
        HeroWords(
          title: Text("\(editor.name) is archived"),
          line: Text("What it knows stays, and it does nothing until you bring it back."))
        Pill("Bring back", .pale, id: "bot.edit.back") { Task { await editor.bringBack() } }
          .disabled(editor.isBusy || !isLive)
      }
      .frame(maxWidth: .infinity)
    case .removed(let shared):
      HeroWords(
        title: Text("\(editor.name) is removed"), line: Text(verbatim: BotEditWords.shared(shared))
      )
      .frame(maxWidth: .infinity)
    }
  }
}

/// The bots that were put away, each with its way back.
struct ArchivedBots: View {
  let bots: [BotRecord]
  let workspace: Workspace
  let stage: Stage
  @State private var busy: Slug?

  var body: some View {
    if !bots.isEmpty {
      GroupLabel("Archived")
      ForEach(bots, id: \.slug) { bot in
        ListRow(Text(verbatim: bot.name), line: Text("It does nothing until it is back.")) {
          Avatar(BotFace(bot), state: .asleep, size: Size.Avatar.list)
        } end: {
          WordButton("Bring back", .ink, id: "archived.\(bot.slug).back") { bringBack(bot.slug) }
            .disabled(busy != nil || !workspace.link.isLive)
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("archived.\(bot.slug)")
      }
    }
  }

  private func bringBack(_ bot: Slug) {
    busy = bot
    Task {
      do { try await workspace.archive(bot, false) } catch {
        stage.problem = Words.problem(error)
      }
      busy = nil
    }
  }
}
