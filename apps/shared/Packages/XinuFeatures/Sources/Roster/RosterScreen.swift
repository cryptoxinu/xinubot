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
    .tint(.gray)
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

private struct BotRow: View {
  let entry: RosterModel.Entry
  let model: RosterModel
  let isPinned: Bool
  let open: () -> Void
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    Button(action: open) {
      Group {
        if typeSize.isAccessibilitySize {
          VStack(alignment: .leading, spacing: Space.s) {
            HStack(spacing: Space.m) {
              Face(entry.face, size: Size.faceRow)
              name
              Spacer(minLength: 0)
              mark
            }
            status.font(.subheadline).lineLimit(3)
            if let time { Text(time).font(.subheadline).foregroundStyle(.secondary) }
          }
        } else {
          HStack(spacing: Space.m) {
            Face(entry.face, size: Size.faceRow)
            VStack(alignment: .leading, spacing: Space.hair) {
              HStack(alignment: .firstTextBaseline, spacing: Space.xs) {
                name
                Spacer(minLength: Space.s)
                if let time { Text(time).font(.subheadline).foregroundStyle(.secondary) }
              }
              HStack(alignment: .top, spacing: Space.s) {
                status.font(.subheadline).lineLimit(2, reservesSpace: true)
                  .frame(maxWidth: .infinity, alignment: .leading)
                mark
              }
            }
          }
        }
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("bot.\(entry.id)")
  }

  private var name: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.xs) {
      Text(entry.face.name).font(.headline).lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
      if isPinned {
        Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.tertiary)
          .accessibilityLabel("Pinned")
      }
    }
  }

  /// How many cards wait for the owner, or a dot for what was not read yet.
  @ViewBuilder private var mark: some View {
    if entry.waiting > 0 {
      Text(entry.waiting, format: .number).font(.caption.weight(.bold)).monospacedDigit()
        .foregroundStyle(Tint.onBubble)
        .padding(.horizontal, Space.s).padding(.vertical, Space.hair)
        .background(Tint.bubble, in: .capsule)
        .accessibilityLabel("\(entry.waiting) waiting for you")
    } else if entry.isUnread {
      Circle().fill(Tint.accent).frame(width: Size.dot, height: Size.dot)
        .padding(.top, Space.xs)
        .accessibilityLabel("Unread")
    }
  }

  private var status: Text {
    if let run = entry.working, model.workspace.link.isLive {
      return Text(WorkingLine.words(run)).foregroundStyle(entry.face.colour)
    }
    guard let last = entry.toOpen?.last else {
      return Text("Write a message to begin").foregroundStyle(.secondary)
    }
    let words = Self.preview(last)
    return Text(last.role == .owner ? "You: \(words)" : words).foregroundStyle(.secondary)
  }

  /// The first words, without the signs of Markdown.
  static func preview(_ message: MessageRecord) -> String {
    for block in message.blocks {
      switch block {
      case .text(let text):
        let line = Markdown.blocks(text.text).lazy.compactMap(plain).first ?? ""
        if !line.isEmpty { return line }
      case .attachment(let file): return file.name
      default: continue
      }
    }
    return "Sent a card"
  }

  private static func plain(_ block: Markdown.Block) -> String? {
    switch block {
    case .paragraph(let text), .heading(_, let text), .item(_, _, let text), .quote(let text):
      String(Markdown.inline(text).characters).replacingOccurrences(of: "\n", with: " ")
    case .code: "Code"
    case .table: "A table"
    case .rule: nil
    }
  }

  private var time: String? {
    guard let last = entry.toOpen?.last else { return nil }
    let date = Date(millis: last.createdAt)
    let now = model.workspace.now()
    let calendar = Calendar.current
    if calendar.isDate(date, inSameDayAs: now) {
      return date.formatted(date: .omitted, time: .shortened)
    }
    if now.timeIntervalSince(date) < 6 * 24 * 60 * 60 {
      return date.formatted(.dateTime.weekday(.wide))
    }
    return date.formatted(date: .numeric, time: .omitted)
  }
}
