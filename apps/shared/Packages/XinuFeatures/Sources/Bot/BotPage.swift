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
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    ScrollView {
      if let entry = model.entry(bot) {
        LazyVStack(alignment: .leading, spacing: 0) {
          Hero(entry.face, state: model.state(entry), title: Text(verbatim: entry.face.name))
          cards(entry).padding(.top, Space.page)
          if !entry.threads.isEmpty {
            GroupLabel("Threads").padding(.top, Space.m)
            ForEach(entry.threads) { thread in
              ThreadRow(thread: thread, now: model.workspace.now()) { go(.thread(thread.id)) }
            }
          }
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
    .saysDone(stage)
    .background(Tint.canvas)
    .readsModels(for: .bot(bot), model.workspace, stage, into: $models)
    .task(id: model.workspace.link.isLive) { await model.access.load() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("bot.page")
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

/// One talk: what it is about, its last words and when.
private struct ThreadRow: View {
  let thread: ThreadSummary
  let now: Date
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      ListRow(
        Text(verbatim: thread.thread.title.isEmpty ? "Untitled" : thread.thread.title),
        line: thread.last.map { Text(verbatim: BotRow.preview($0)) }
      ) {
        EmptyView()
      } end: {
        if let last = thread.last {
          Text(verbatim: Words.when(Date(millis: last.createdAt), now: now)).font(Letters.small)
        }
      }
      .lineLimit(1)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("thread.\(thread.id)")
  }
}
