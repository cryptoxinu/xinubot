import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// "How I do things": what the bots go by when they do a task as the owner would. Opened from "What it knows".
struct WaysPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: WaysModel
  @State private var opened: String?
  @State private var correcting: Correcting?

  private struct Correcting: Identifiable {
    let way: WayRow
    var id: String { way.key }
  }

  init(
    workspace: Workspace, roster: RosterModel, stage: Stage, space: Slug,
    go: @escaping (Place) -> Void
  ) {
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    self.go = go
    _model = State(initialValue: WaysModel(workspace, space: space))
  }

  var body: some View {
    SidePage("How I do things", id: "ways") {
      VStack(alignment: .leading, spacing: Space.l) {
        head
        if !workspace.link.isLive { offline }
        found
      }
      .padding(.top, Space.l)
    } buttons: {
    }
    .rereads(workspace, stage, on: workspace.news.rules) { await model.read() }
    .task(id: model.space) { if model.known == nil, workspace.link.isLive { await model.read() } }
    .task(id: model.known?.past == .running && workspace.link.isLive) {
      // The end of the look makes no event.
      while model.known?.past == .running, workspace.link.isLive, !Task.isCancelled {
        try? await Task.sleep(for: Self.pause)
        if !Task.isCancelled { await model.read() }
      }
    }
    .sheet(item: $correcting) { one in
      WaySheet(way: one.way) {
        try await model.correct(one.way, to: $0)
        opened = nil
      }
      .sheetLook()
    }
  }

  private static let pause: Duration = .seconds(3)

  private var head: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Sentence {
        Text("What your bots go by in")
        InlinePill(Words.space(model.space), id: "ways.space") {
          ForEach(roster.spaces(of: nil), id: \.self) { space in
            Button(Words.space(space)) {
              model.show(space)
              opened = nil
            }
          }
        }
      }
      .font(Letters.lead).foregroundStyle(Tint.ink)
      Text(
        "Learned only from what you do yourself. It gives no bot a new right: what needs your yes still needs it."
      )
      .font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.horizontal, Space.page)
  }

  private var offline: some View {
    Text(
      model.known == nil
        ? "Your Mac cannot be reached. What your bots go by is kept there, and shows up when it is back."
        : "Your Mac cannot be reached. You can change something here when it is back."
    )
    .font(Letters.second).foregroundStyle(Tint.text2)
    .padding(.horizontal, Space.page)
    .accessibilityIdentifier("ways.offline")
  }

  @ViewBuilder private var found: some View {
    if let known = model.known {
      WaysList(known: known, isLive: workspace.link.isLive, opened: $opened) { act in
        do { try await perform(act) } catch is CancellationError {} catch {
          stage.problem = Self.problem(error, act)
        }
      }
    } else if let problem = model.problem, workspace.link.isLive {
      VStack(alignment: .leading, spacing: Space.s) {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
        QuietAction(.tryNow, id: "ways.again") { Task { await model.read() } }
      }
      .padding(.horizontal, Space.page)
    } else if workspace.link.isLive {
      ComingRows("What your bots go by is on its way")
    }
  }

  private func perform(_ act: WayAct) async throws {
    switch act {
    case .correct(let way): correcting = Correcting(way: way)
    case .remove(let way):
      try await model.remove(way)
      opened = nil
    case .bringBack(let way): try await model.bringBack(way)
    case .learn(let area, let on): try await model.learn(area, on)
    case .startTalk: if let thread = try await model.startTalk() { go(.thread(thread)) }
    case .openTalk(let thread): go(.thread(thread))
    case .lookAtPast: try await model.lookAtPast()
    case .clear:
      try await model.clear()
      opened = nil
    }
  }

  static func problem(_ error: any Error, _ act: WayAct) -> String {
    if case .startTalk = act, (error as? DaemonError)?.code == .invalidArgument {
      return "The questions come in a chat. Open one with a bot of this space first."
    }
    return Words.problem(error)
  }
}

/// How it really is, in the owner's own words. They take the place of what was worked out.
struct WaySheet: View {
  let way: WayRow
  let save: (String) async throws -> Void
  @State private var said: String
  @State private var isBusy = false
  @State private var problem: String?
  @Environment(\.dismiss) private var dismiss

  init(way: WayRow, save: @escaping (String) async throws -> Void) {
    self.way = way
    self.save = save
    _said = State(initialValue: way.sure == .said ? way.text : "")
  }

  var body: some View {
    AskSheet(alignment: .leading) {
      WayWordsField(way: way, said: $said, problem: problem)
    } buttons: {
      Pill("Save", size: .large, id: "way.save") {
        isBusy = true
        Task {
          do {
            try await save(words)
            dismiss()
          } catch { problem = CorrectSheet.saveProblem(error) }
          isBusy = false
        }
      }
      .disabled(isBusy || words.isEmpty || words == way.text || words.count > Self.most)
      WordButton("Cancel", id: "way.close") { dismiss() }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("way")
  }

  /// As the contract has it.
  private static let most = 300
  private var words: String { said.trimmingCharacters(in: .whitespacesAndNewlines) }
}

struct WayWordsField: View {
  let way: WayRow
  @Binding var said: String
  let problem: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("How do you do it?").font(Letters.heading).accessibilityAddTraits(.isHeader)
      if way.sure != .said {
        Text(verbatim: "Learned: \(way.text)").exactly().font(Letters.message)
          .foregroundStyle(Tint.text2).padding(.top, Space.s)
      }
      TextField("I take no meetings before 10:00", text: $said, axis: .vertical)
        .font(Letters.message).entryLook().accessibilityLabel(Text("How do you do it?"))
        .accessibilityIdentifier("way.text")
      Text("Your bots go by your words, until you change them.")
        .font(Letters.small).foregroundStyle(Tint.text2)
      if let problem {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("way.problem")
      }
    }
    .foregroundStyle(Tint.ink)
    .fixedSize(horizontal: false, vertical: true)
  }
}
