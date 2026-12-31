import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// "What it knows": every thing that the bots know, as a sentence with where it comes from. A tap opens what the owner
/// can do with it. Opened from "You" for all bots, and from the page of one bot.
struct MemoryPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: MemoryModel
  @State private var opened: String?
  @State private var correcting: KnownThing?
  @State private var reading: EarlierTalk?
  @State private var adding: Adding?
  @FocusState private var isTyping: Bool

  init(
    workspace: Workspace, roster: RosterModel, stage: Stage, bot: Slug?,
    go: @escaping (Place) -> Void
  ) {
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    self.go = go
    let spaces = roster.spaces(of: bot)
    _model = State(initialValue: MemoryModel(workspace, bot: bot, space: spaces[0]))
  }

  var body: some View {
    SidePage("What it knows", id: "memory") {
      VStack(alignment: .leading, spacing: Space.l) {
        question
        SearchField(
          text: $model.asked.words, isTyping: $isTyping, in: .page, id: "memory.search"
        )
        .padding(.horizontal, Space.page)
        if !workspace.link.isLive { offline }
        ways
        found
      }
      .padding(.top, Space.l)
    } buttons: {
      if let reader {
        Pill("Add something", .pale, size: .large, id: "memory.add") { adding = Adding(by: reader) }
          .disabled(!workspace.link.isLive)
      }
    }
    .rereads(workspace, stage, on: workspace.news.rules) {
      await model.read()
      await roster.suggestions.load()
    }
    .task(id: model.asked) {
      // Each letter is a new question. Only the last one is asked.
      try? await Task.sleep(for: Self.pause)
      if !Task.isCancelled, workspace.link.isLive, !model.isAnswered { await model.read() }
    }
    .sheet(item: $adding) { adding in
      AddSheet { try await model.add($0, by: adding.by) }.sheetLook()
    }
    .sheet(item: $correcting) { thing in
      CorrectSheet(thing: thing) {
        try await model.correct(thing, to: $0, bots: roster.bots(in: model.asked.space).map(\.slug))
        opened = nil
      }
      .sheetLook()
    }
    .sheet(item: $reading) { talk in
      EarlierSheet(
        now: workspace.now(),
        canPurge: stage.catalog.hasSurface(MessageAct.purgeSheet)
      ) {
        try await model.talk(talk.ref, after: $0)
      } purge: {
        // One sheet at a time: the one that shows what goes takes the place of this one.
        reading = nil
        Task { await stage.perform(MessageAct.purge(talk.ref), card: nil) }
      }
    }
  }

  private static let pause: Duration = .milliseconds(250)

  private var question: some View {
    let bot = model.asked.bot.flatMap { slug in roster.faces.first { $0.slug == slug } }
    return Sentence {
      Text("What")
      InlinePill(bot?.name ?? "all bots", bot: bot, id: "memory.bot") {
        Button("all bots") { ask(bot: nil) }
        ForEach(roster.bots(in: model.asked.space), id: \.slug) { face in
          Button(face.name) { ask(bot: face.slug) }
        }
      }
      Text(bot == nil ? "know about you in" : "knows about you in")
      InlinePill(Words.space(model.asked.space), id: "memory.space") {
        ForEach(roster.spaces(of: model.asked.bot), id: \.self) { space in
          Button(Words.space(space)) {
            model.asked.space = space
            opened = nil
          }
        }
      }
    }
    .font(Letters.lead).foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.page)
  }

  private func ask(bot: Slug?) {
    model.asked.bot = bot
    opened = nil
  }

  /// What waits for a yes, and what the owner wrote for all bots by hand.
  @ViewBuilder private var ways: some View {
    if !model.isSearch {
      let facts = roster.suggestions.all.count { $0.kind == .fact }
      if facts > 0 {
        QuietAction(
          to: Text(facts == 1 ? "1 waits for your yes" : "\(facts) wait for your yes"),
          id: "memory.suggestions"
        ) { go(.suggestions) }
        .padding(.horizontal, Space.page)
      }
      if model.asked.bot == nil {
        Sentence(gap: Space.s, between: Space.s) {
          Pill("How I do things", .pale, id: "memory.ways") { go(.ways(model.asked.space)) }
          Pill("About you", .pale, id: "memory.profile") { go(.file(HomePath.profile)) }
          Pill("Always", .pale, id: "memory.standing") { go(.file(HomePath.standing)) }
          Pill("Your voices", .pale, id: "memory.voices") { go(.voices) }
          Pill("People", .pale, id: "memory.people") { go(.people(model.asked.space)) }
          Pill("Wiki", .pale, id: "memory.wiki") {
            go(.surface(WikiSurface.route(model.asked.space)))
          }
        }
        .padding(.horizontal, Space.page)
      }
    }
  }

  /// The bot that reads what is written by hand: the one of the page, or the first one of the space.
  private var reader: Slug? {
    let here = roster.bots(in: model.asked.space).map(\.slug)
    return model.asked.bot ?? here.first { roster.entry($0)?.bot.primary == true } ?? here.first
  }

  private var offline: some View {
    Text(
      model.isKnown
        ? "Your Mac cannot be reached. You can change something here when it is back."
        : "Your Mac cannot be reached. What your bots know is kept there, and shows up when it is back."
    )
    .font(Letters.second).foregroundStyle(Tint.text2)
    .padding(.horizontal, Space.page)
    .accessibilityIdentifier("memory.offline")
  }

  @ViewBuilder private var found: some View {
    if model.isKnown, model.isEmpty {
      nothing
    } else if model.isKnown {
      KnownList(
        model: model, bots: roster.faces, sharing: roster.bots(in: model.asked.space),
        now: workspace.now(), isLive: workspace.link.isLive,
        canPurge: stage.catalog.hasSurface(MessageAct.purgeSheet), opened: $opened
      ) { act in
        do { try await perform(act) } catch is CancellationError {} catch {
          stage.problem = Words.problem(error)
        }
      }
    } else if let problem = model.problem, workspace.link.isLive {
      VStack(alignment: .leading, spacing: Space.s) {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
        QuietAction(.tryNow, id: "memory.again") { Task { await model.read() } }
      }
      .padding(.horizontal, Space.page)
    } else if workspace.link.isLive {
      ComingRows("What your bots know is on its way")
    }
  }

  @ViewBuilder private var nothing: some View {
    if model.isSearch {
      Text("Nothing matches").font(Letters.second).foregroundStyle(Tint.text2)
        .frame(maxWidth: .infinity).padding(.top, Space.xl)
        .accessibilityIdentifier("memory.nothing")
    } else {
      Hero(
        .app, title: Text("Nothing yet"),
        line: Text(
          "Tell a bot something about you, such as “I am allergic to peanuts”. It then stands here."
        )
      )
      .padding(.top, Space.l)
    }
  }

  private func perform(_ act: KnownAct) async throws {
    switch act {
    case .correct(let thing): correcting = thing
    case .forget(let thing): try await model.forget(thing)
    case .bringBack(let thing): try await model.bringBack(thing)
    case .share(let thing, let bot): try await model.share(thing, with: bot)
    case .undoShare(let thing): try await model.undoShare(thing)
    case .undo(let line): try await model.undo(line)
    case .more: try await model.readMore()
    case .openThread(let thread): go(.thread(thread))
    case .purge(let thing):
      await stage.perform(MessageAct.purge(thing.ref), card: nil)
    case .openEarlier(let talk): reading = talk
    case .purgeEarlier(let imports):
      await stage.perform(MessageAct.purge(imports.joined(separator: "\n")), card: nil)
    case .openImport(let one):
      stage.surface = ImportSurface.list(one.id, space: model.asked.space)
    case .takeBack(let one): await stage.perform(MessageAct.purge(one.id), card: nil)
    }
  }
}

extension RosterModel {
  /// The bots that work in a space, in the order of the list.
  func bots(in space: Slug) -> [BotFace] {
    (pinned + others + hidden).filter { $0.bot.spaces.contains(space) }.map(\.face)
  }

  /// The spaces of one bot, or of all. Never none, as a page has to ask about one.
  func spaces(of bot: Slug?) -> [Slug] {
    let all = bot.flatMap { entry($0).map { [$0] } } ?? pinned + others + hidden
    let there = Set(all.flatMap(\.bot.spaces))
    let known = SignInFlow.usualSpaces.filter(there.contains)
    let found = known + there.subtracting(known).sorted()
    return found.isEmpty ? SignInFlow.usualSpaces : found
  }
}

/// What the owner puts right: the value alone, as what it is about stays the same.
struct CorrectSheet: View {
  let thing: KnownThing
  let save: (String) async throws -> Void
  @State private var value: String
  @State private var isBusy = false
  @State private var problem: String?
  @Environment(\.dismiss) private var dismiss

  init(thing: KnownThing, save: @escaping (String) async throws -> Void) {
    self.thing = thing
    self.save = save
    _value = State(initialValue: thing.value)
  }

  var body: some View {
    AskSheet(alignment: .leading) {
      CorrectWords(thing: thing, value: $value, problem: problem)
    } buttons: {
      Pill("Save", size: .large, id: "correct.save") {
        isBusy = true
        Task {
          do {
            try await save(said)
            dismiss()
          } catch { problem = Self.saveProblem(error) }
          isBusy = false
        }
      }
      .disabled(isBusy || said.isEmpty || said == thing.value)
      WordButton("Cancel", id: "correct.close") { dismiss() }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("correct")
  }

  static func saveProblem(_ error: any Error) -> String {
    switch error {
    case is NoWord:
      "Xinu Bot didn’t confirm the change. Check the memory before trying again."
    case DaemonError.down, TransportError.unreachable:
      "Xinu Bot is offline. Your correction wasn’t saved. Try again when it reconnects."
    default: Words.problem(error)
    }
  }

  private var said: String { value.trimmingCharacters(in: .whitespacesAndNewlines) }
}

struct CorrectWords: View {
  let thing: KnownThing
  @Binding var value: String
  let problem: String?

  var body: some View {
    let before = KnownWords.before(thing)
    VStack(alignment: .leading, spacing: Space.s) {
      Text("What is right?").font(Letters.heading).accessibilityAddTraits(.isHeader)
      if !before.isEmpty {
        Text(verbatim: before).exactly().font(Letters.message).foregroundStyle(Tint.text2)
          .padding(.top, Space.s)
      }
      TextField("What is right?", text: $value, axis: .vertical).font(Letters.message)
        .entryLook().accessibilityLabel(Text("What is right? \(before)"))
        .accessibilityIdentifier("correct.text")
      Text(
        "Bots that know this will receive the correction. The previous version stays in your history."
      )
      .font(Letters.small).foregroundStyle(Tint.text2)
      if let problem {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("correct.problem")
      }
    }
    .foregroundStyle(Tint.ink)
    .fixedSize(horizontal: false, vertical: true)
  }
}
