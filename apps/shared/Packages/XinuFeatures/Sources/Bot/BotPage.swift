import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// Who a bot is, what it does now, and everything it was talked with about. A lane that brings Routines or
/// another part of a bot adds its card here.
struct BotPage: View {
  let bot: Slug
  let model: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var models: ModelPickerAnswer?
  @Environment(KeptViewsModel.self) private var kept: KeptViewsModel?
  @State private var saving: ThreadId?
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    ScrollView {
      if let entry = model.entry(bot) {
        LazyVStack(alignment: .leading, spacing: 0) {
          BotHead(entry: entry, model: model, stage: stage)
          cards(entry).padding(.top, Space.page)
          if let kept {
            KeptViewRows(
              bot: entry.face, model: kept, stage: stage, now: model.workspace.now(), go: go)
          }
          TalkList(
            entry: entry, stage: stage, now: model.workspace.now(),
            open: { go(.thread($0)) }, save: { saving = $0 })
        }
        .padding(.top, Space.xl).padding(.bottom, Space.xxl).pageWidth()
      } else if model.isLoaded {
        // It was archived or removed, here or on another device.
        HeroWords(
          title: Text("Not in your list any more"),
          line: Text("Search your bots to bring back one that is archived.")
        )
        .padding(.horizontal, Space.page).padding(.top, Space.xxl).pageWidth()
        .accessibilityIdentifier("bot.gone")
      }
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        if Compat.isPhone {
          RoundButton("Back", "chevron.left", id: "header.back") { dismiss() }
        }
      } trailing: {
        if let entry = model.entry(bot) { menu(entry) }
      }
      .padding(.bottom, Space.tight)
    }
    .swipeActionsContainer()
    .saysDone(stage)
    .savesTalk($saving, stage)
    .background(Tint.canvas)
    .readsModels(for: .bot(bot), model.workspace, stage, into: $models)
    .task(id: model.workspace.link.isLive) { await model.access.load() }
    .task(id: ListMoment(isLive: model.workspace.link.isLive, kept: kept?.views(of: bot).count)) {
      if model.workspace.link.isLive { await kept?.readRemoved(of: bot) }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("bot.page")
  }

  /// Another device can remove one, or bring it back.
  private struct ListMoment: Equatable {
    let isLive: Bool
    let kept: Int?
  }

  private func cards(_ entry: RosterModel.Entry) -> some View {
    PageCards {
      PageCard(
        "tray", "Needs you", line: entry.needs.first.map(NeedWords.whole) ?? "Nothing waits",
        isWhole: entry.needs.first.map(NeedWords.namesPlace) == true, id: "bot.needs"
      ) {
        go(entry.needs.first.map { .thread($0.threadId) } ?? .inbox)
      }
      PageCard("bolt", "Now", line: now(entry), id: "bot.now") {
        if let thread = entry.toOpen { go(.thread(thread.id)) }
      } mark: {
        if entry.run != nil {
          Avatar(entry.face, state: model.state(entry), size: Size.Avatar.sentence)
        }
      }
      PageCard("brain", "Thinks with", line: PickerWords.short(models), id: "bot.model") {
        let opens = PickerSurface.route(bot: bot)
        Task { await stage.perform(.open(surface: opens.surface, opens.parameters), card: nil) }
      }
      PageCard(
        "book", "Memory", line: "What \(entry.face.name) knows about you", id: "bot.memory"
      ) { go(.memory(bot)) }
      PageCard(
        "doc.text", "Library", line: "Files, notes and tasks", id: "bot.library"
      ) { go(.library(bot)) }
      PageCard(
        TrackerPlaces.symbol, "Trackers", line: TrackerPlaces.card(entry.face.name),
        id: "bot.trackers"
      ) { go(.surface(TrackersSurface.route(bot))) }
      PageCard(
        "repeat", "Routines", line: RoutineWords.card(entry.face.name), id: "bot.routines"
      ) { go(.surface(RoutinesSurface.route(bot))) }
      PageCard(
        SystemWords.symbol, "Systems", line: SystemWords.card(entry.face.name), id: "bot.systems"
      ) { go(.surface(SystemsSurface.route(bot))) }
      if entry.bot.state == .active {
        PageCard(
          "lightbulb", "Ideas", line: IdeaWords.card(entry.face.name), id: "bot.ideas"
        ) { go(.surface(IdeasSurface.route(bot))) }
        PageCard(
          "square.and.arrow.up", "Share bot", line: "A copy for somebody else", id: "bot.share"
        ) { go(.shareBot(bot)) }
      }
      PageCard("hand.raised", "May do", line: mayDo, id: "bot.access") { go(.access(bot)) }
      PageCard("slider.horizontal.3", "How it works", line: "Character and model", id: "bot.change")
      {
        go(.botEdit(bot))
      }
    }
  }

  private var mayDo: String {
    if model.access.isOutOfReach { return "Not known right now" }
    if model.access.rules == nil { return "One moment" }
    return model.access.isFull(bot) ? "Full access" : "Asks first"
  }

  private func now(_ entry: RosterModel.Entry) -> String {
    if entry.bot.state != .active { return "It is not active." }
    if model.workspace.link.isOutOfReach { return "Your Mac cannot be reached." }
    return entry.run.map(WorkingLine.words) ?? "Ready"
  }

  private func menu(_ entry: RosterModel.Entry) -> some View {
    Menu {
      ForEach(entry.bot.spaces, id: \.self) { space in
        Button("New thread in \(Words.space(space))", systemImage: "square.and.pencil") {
          Task {
            do { go(.thread(try await model.newThread(with: entry.bot, in: space))) } catch {
              stage.problem = Words.problem(error)
            }
          }
        }
      }
      Divider()
      Button(
        entry.isPinned ? "Unpin" : "Pin", systemImage: entry.isPinned ? "pin.slash" : "pin"
      ) { Task { await model.pin(entry.id, !entry.isPinned) } }
      let isHidden = model.hidden.contains(entry)
      Button(isHidden ? "Show" : "Hide", systemImage: isHidden ? "eye" : "eye.slash") {
        Task { await model.hide(entry.id, !isHidden) }
      }
    } label: {
      RoundLabel("More", "ellipsis")
    }
    .buttonStyle(.plain).accessibilityIdentifier("bot.menu")
  }
}
