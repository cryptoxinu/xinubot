import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// All bots, like a list of talks.
public struct RosterScreen: View {
  private let model: RosterModel
  private let stage: Stage
  @Binding private var opened: ThreadId?
  @State private var showsHidden = false

  public init(model: RosterModel, stage: Stage, opened: Binding<ThreadId?>) {
    self.model = model
    self.stage = stage
    _opened = opened
  }

  public var body: some View {
    List {
      ForEach(model.sections) { section in
        if let name = section.name {
          Section(name) { rows(section.entries) }
        } else {
          Section { rows(section.entries) }.listSectionSeparator(.hidden)
        }
      }
      if !model.hidden.isEmpty {
        Section(isExpanded: $showsHidden) {
          rows(model.hidden)
        } header: {
          Button {
            withAnimation(Motion.quick) { showsHidden.toggle() }
          } label: {
            Label("Hidden", systemImage: showsHidden ? "chevron.down" : "chevron.right")
          }
          .accessibilityIdentifier("roster.hidden")
        }
      }
    }
    .listStyle(.plain)
    // On the list alone: further out it would take the place of the banner's.
    .accessibilityIdentifier("roster")
    .overlay { if model.isLoaded, model.sections.isEmpty, model.hidden.isEmpty { empty } }
    .safeAreaInset(edge: .top, spacing: 0) { LinkBanner(workspace: model.workspace) }
    .navigationTitle("Bots")
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button("Without asking", systemImage: "checkmark.shield") {
          stage.surface = SurfaceRoute(surface: MandatesSurface.id)
        }
        .accessibilityIdentifier("roster.mandates")
      }
    }
    .alert("The list changed on another device", isPresented: lost) {
      Button("OK") {}
    } message: {
      Text("Here is the newest one. Make your change again if you still want it.")
    }
  }

  private var lost: Binding<Bool> {
    Binding(get: { model.lostChange }, set: { model.lostChange = $0 })
  }

  private var empty: some View {
    ContentUnavailableView(
      "No bots yet", systemImage: "bubble.left.and.text.bubble.right",
      description: Text(
        model.workspace.link.isLive
          ? "Bots that you make on your Mac show up here."
          : "They show up when your Mac can be reached."))
  }

  private func rows(_ entries: [RosterModel.Entry]) -> some View {
    ForEach(entries) { entry in
      BotRow(entry: entry, model: model, isPinned: model.isPinned(entry.id)) { open(entry) }
        .listRowInsets(
          EdgeInsets(top: Space.m, leading: Space.l, bottom: Space.m, trailing: Space.l)
        )
        .swipeActions(edge: .leading) { pin(entry) }
        .swipeActions(edge: .trailing) { hide(entry) }
        .contextMenu {
          pin(entry)
          hide(entry)
          Divider()
          ForEach(entry.bot.spaces, id: \.self) { space in
            Button("New thread in \(Words.space(space))", systemImage: "square.and.pencil") {
              start(entry, space)
            }
          }
        }
    }
  }

  private func pin(_ entry: RosterModel.Entry) -> some View {
    let on = model.isPinned(entry.id)
    return Button(on ? "Unpin" : "Pin", systemImage: on ? "pin.slash" : "pin") {
      Task { await model.pin(entry.id, !on) }
    }
    .tint(Tint.accent)
  }

  private func hide(_ entry: RosterModel.Entry) -> some View {
    let on = model.hidden.contains(entry)
    return Button(on ? "Show" : "Hide", systemImage: on ? "eye" : "eye.slash") {
      Task { await model.hide(entry.id, !on) }
    }
    .tint(Tint.aside)
  }

  private func open(_ entry: RosterModel.Entry) {
    if let thread = entry.toOpen {
      opened = thread.id
    } else if let space = entry.bot.spaces.first {
      start(entry, space)
    }
  }

  private func start(_ entry: RosterModel.Entry, _ space: Slug) {
    Task {
      do { opened = try await model.newThread(with: entry.bot, in: space) } catch {
        stage.problem = Words.problem(error)
      }
    }
  }
}
