import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What the bots know: where each thing comes from, who may use it, and how it goes.
struct MemoryPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: MemoryModel
  @State private var open: String?
  @State private var isAdding = false
  @State private var newWords = ""
  @FocusState private var isTyping: Bool

  init(
    bot: Slug?, workspace: Workspace, roster: RosterModel, stage: Stage,
    go: @escaping (Place) -> Void
  ) {
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    self.go = go
    let space = Self.spaces(of: bot, roster).first ?? "personal"
    _model = State(
      initialValue: MemoryModel(bot: bot, space: space, workspace: workspace, stage: stage))
  }

  /// Those of the bot, or of all bots, "personal" first.
  static func spaces(of bot: Slug?, _ roster: RosterModel) -> [Slug] {
    let all = roster.entries.filter { bot == nil || $0.id == bot }.flatMap(\.bot.spaces)
    return Set(all).sorted { ($0 != "personal", $0) < ($1 != "personal", $1) }
  }

  var body: some View {
    SidePage("Memory", id: "memory") {
      LazyVStack(alignment: .leading, spacing: 0) {
        whose.padding(.horizontal, Space.page)
        TextField("Search", text: $model.words).entryLook()
          .submitLabel(.search).autocorrectionDisabled()
          .disabled(!workspace.link.isLive)
          .accessibilityIdentifier("memory.search")
          .padding(.horizontal, Space.page).padding(.top, Space.l)
        if !facts.isEmpty {
          QuietAction(
            to: Text(
              facts.count == 1 ? "1 waits for your yes" : "\(facts.count) wait for your yes"),
            id: "memory.suggestions"
          ) { go(.suggestions) }
          .padding(.horizontal, Space.page).padding(.top, Space.l)
        }
        if model.scope.bot == nil, !model.isSearching { yours }
        content
      }
      .padding(.top, Space.l)
    } buttons: {
      foot
    }
    .rereads(workspace, stage) { await model.read() }
    .rereads(workspace, stage, on: workspace.news.rules) { await roster.suggestions.load() }
    .task(id: model.words) {
      // Not at every letter.
      if model.isSearching { try? await Task.sleep(for: Self.pause) }
      if !Task.isCancelled { await model.find() }
    }
  }

  /// What the owner writes for all bots by hand.
  private var yours: some View {
    ScrollView(.horizontal) {
      HStack(spacing: Space.s) {
        Pill("About you", .pale, id: "memory.profile") { go(.file(HomePath.profile)) }
        Pill("Always", .pale, id: "memory.standing") { go(.file(HomePath.standing)) }
        Pill("Your voices", .pale, id: "memory.voices") { go(.voices) }
      }
      .padding(.horizontal, Space.page)
    }
    .scrollIndicators(.hidden).padding(.top, Space.l)
  }

  private var facts: [ProposalRecord] { roster.suggestions.all.filter { $0.kind == .fact } }

  private static let pause: Duration = .milliseconds(300)

  // MARK: Whose

  private var whose: some View {
    Sentence {
      Text("What")
      InlinePill(model.scope.bot.map { name($0) } ?? "your bots", id: "memory.bot") {
        if model.scope.bot != nil { Button("your bots") { look(at: nil) } }
        ForEach(roster.entries.filter { $0.id != model.scope.bot }) { entry in
          Button(entry.face.name) { look(at: entry.id) }
        }
      }
      Text(model.scope.bot == nil ? "know in" : "knows in")
      let spaces = Self.spaces(of: model.scope.bot, roster)
      if spaces.count > 1 {
        InlinePill(Words.space(model.scope.space), id: "memory.space") {
          ForEach(spaces.filter { $0 != model.scope.space }, id: \.self) { space in
            Button(Words.space(space)) {
              look(at: MemoryModel.Scope(bot: model.scope.bot, space: space))
            }
          }
        }
      } else {
        Text(Words.space(model.scope.space))
      }
    }
    .font(Letters.note).foregroundStyle(Tint.ink)
  }

  private func look(at bot: Slug?) {
    let spaces = Self.spaces(of: bot, roster)
    let space = spaces.contains(model.scope.space) ? model.scope.space : spaces.first
    look(at: MemoryModel.Scope(bot: bot, space: space ?? model.scope.space))
  }

  private func look(at scope: MemoryModel.Scope) {
    open = nil
    Task { await model.look(at: scope) }
  }

  private func name(_ bot: Slug) -> String { roster.name(of: bot) }

  // MARK: The list

  @ViewBuilder private var content: some View {
    if model.isSearching {
      results
    } else if !model.items.isEmpty || !model.lines.isEmpty {
      list
    } else if model.isLoaded {
      HeroWords(title: Text(MemoryWords.nothing), line: Text(MemoryWords.howItComes))
        .frame(maxWidth: .infinity).padding(.horizontal, Space.xl).padding(.top, Space.xxl)
    } else if let words = model.problem
      ?? (workspace.link.isOutOfReach ? MemoryWords.outOfReach : nil)
    {
      note(words, id: "memory.problem")
    } else {
      ProgressView().frame(maxWidth: .infinity).padding(.top, Space.xxl)
    }
  }

  @ViewBuilder private var list: some View {
    let now = workspace.now()
    ForEach(grouped(now), id: \.title) { group in
      GroupLabel("\(group.title)")
      ForEach(group.things) { row($0, now) }
    }
    if model.next != nil {
      if let problem = model.problem {
        FootLine(Text(verbatim: problem)) {
          FootButton("Try again", id: "memory.again") { Task { await model.more() } }
        }
        .padding(.horizontal, Space.page).padding(.top, Space.m)
      } else {
        // It comes into view only at the end of what was read.
        ProgressView().frame(maxWidth: .infinity).padding(Space.l)
          .task(id: model.next) { await model.more() }
      }
    }
    if !model.lines.isEmpty {
      GroupLabel("From other parts of the app")
      ForEach(model.lines) { line in
        ListRow(
          Text(MarkedText.attributed(line.text)),
          line: Text(verbatim: "\(line.from), \(MemoryWords.date(line.at, now: now))")
        ) {
          EmptyView()
        } end: {
          QuietAction(.undo, id: "memory.line.\(line.id).undo") {
            Task { await model.undo(line) }
          }
          .disabled(!workspace.link.isLive)
        }
      }
    }
  }

  private struct Day {
    let title: String
    var things: [KnownThing]
  }

  /// In the order of the daemon. A group that comes again, as after a clock that was wrong, stays one.
  private func grouped(_ now: Date) -> [Day] {
    model.items.reduce(into: []) { groups, thing in
      let title = MemoryWords.group(thing.since, now: now)
      if let place = groups.firstIndex(where: { $0.title == title }) {
        groups[place].things.append(thing)
      } else {
        groups.append(Day(title: title, things: [thing]))
      }
    }
  }

  @ViewBuilder private var results: some View {
    if let found = model.found {
      if found.known.isEmpty && found.said.isEmpty {
        note("Nothing about “\(model.words)” is known here.", id: "memory.none")
      }
      if !found.known.isEmpty {
        GroupLabel("Known")
        ForEach(found.known) { row($0, workspace.now()) }
      }
      if !found.said.isEmpty {
        GroupLabel("Said in your talks")
        ForEach(found.said) { said in
          Button {
            go(.thread(said.threadId))
          } label: {
            ListRow(
              Text(MarkedText.attributed(said.title.isEmpty ? "Untitled" : said.title)),
              line: Text(MarkedText.attributed(said.text))
            ) {
              EmptyView()
            } end: {
              Text(Words.when(Date(millis: said.at), now: workspace.now()))
            }
            .lineLimit(3).multilineTextAlignment(.leading)
          }
          .buttonStyle(RowStyle())
          .accessibilityIdentifier("memory.said.\(said.ref)")
        }
      }
    } else if let words = model.problem {
      note(words, id: "memory.problem")
    } else {
      ProgressView().frame(maxWidth: .infinity).padding(.top, Space.xxl)
    }
  }

  private func note(_ words: String, id: String) -> some View {
    Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
      .padding(.horizontal, Space.page).padding(.top, Space.xl)
      .accessibilityIdentifier(id)
  }

  // MARK: One thing

  private func row(_ thing: KnownThing, _ now: Date) -> some View {
    KnownRow(thing: thing, now: now, isOpen: open == thing.ref) {
      open = open == thing.ref ? nil : thing.ref
    } detail: {
      Group { details(thing, now) }.disabled(!workspace.link.isLive)
    }
  }

  @ViewBuilder private func details(_ thing: KnownThing, _ now: Date) -> some View {
    Facts {
      FactRow(Text("From")) {
        Text(verbatim: "\(MemoryWords.origin(thing)), \(MemoryWords.date(thing.since, now: now))")
      }
      if let reason = thing.reason {
        FactRow(Text("Because")) { Text(MarkedText.attributed(reason)) }
      }
      if let due = thing.due {
        FactRow(Text("Until")) { Text(LocalTime.whole(.string(due)) ?? due) }
      }
    }
    Sentence {
      Text("Known to")
      if case .space(let only) = thing.reach, !thing.isOver, !thing.isForgotten {
        InlinePill(MemoryWords.reach(thing) { name($0) }, id: "memory.reach") {
          if only != nil { Button("every bot here") { show(thing, .every) } }
          ForEach(roster.entries.filter { $0.bot.spaces.contains(model.scope.space) }) { entry in
            if only != [entry.id] {
              Button("only \(entry.face.name)") { show(thing, .only(entry.id)) }
            }
          }
        }
      } else {
        Text(MemoryWords.reach(thing) { name($0) })
      }
    }
    .font(Letters.second).foregroundStyle(Tint.ink)
    Abreast(spacing: Space.xl) {
      if let tombstone = thing.tombstoneId {
        QuietAction(.bringBack, id: "memory.bring_back") {
          Task { await model.bringBack(tombstone) }
        }
      } else {
        WordButton("Forget", .ink, id: "memory.forget") { Task { await model.forget(thing) } }
      }
      WordButton("Delete for good", .danger, id: "memory.purge") {
        Task {
          await stage.perform(.open(surface: PurgeSurface.id, ["refs": thing.ref]), card: nil)
        }
      }
    }
  }

  private func show(_ thing: KnownThing, _ whom: KnownBy) {
    Task { await model.show(thing, to: whom) }
  }

  // MARK: The foot

  @ViewBuilder private var foot: some View {
    if model.isLoaded, workspace.link.isOutOfReach {
      Text(verbatim: MemoryWords.stays).font(Letters.small).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("memory.away")
    }
    if let done = model.done {
      switch done {
      case .forgot(let what, _): undo(Text(verbatim: "Forgotten: \(what)"))
      case .shown(let what, _): undo(Text(verbatim: "Changed who knows this: \(what)"))
      case .added(let what):
        Text(MemoryWords.added(what)).font(Letters.small).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("memory.added")
      }
    }
    if isAdding {
      TextField("What should they know?", text: $newWords, axis: .vertical).entryLook()
        .lineLimit(1...Size.fieldLines).focused($isTyping)
        .accessibilityIdentifier("memory.new")
      Pill("Keep it", size: .large, id: "memory.keep") { keep() }
        .disabled(!canKeep)
    } else {
      Pill("Add something", .pale, size: .large, id: "memory.add") {
        isAdding = true
        isTyping = true
      }
      .disabled(!workspace.link.isLive || reader == nil)
    }
  }

  private func undo(_ words: Text) -> some View {
    FootLine(words) {
      FootButton("Undo", id: "memory.undo") { Task { await model.undo() } }
    }
    .lineLimit(2)
  }

  /// Which bot reads what is written by hand.
  private var reader: Slug? {
    if let bot = model.scope.bot { return bot }
    let here = roster.entries.filter { $0.bot.spaces.contains(model.scope.space) }
    return (here.first(where: \.bot.primary) ?? here.first)?.id
  }

  private static let longest = 500
  private var canKeep: Bool {
    let words = newWords.trimmingCharacters(in: .whitespacesAndNewlines)
    return workspace.link.isLive && !words.isEmpty && words.count <= Self.longest
  }

  private func keep() {
    guard let reader else { return }
    let words = newWords.trimmingCharacters(in: .whitespacesAndNewlines)
    Task {
      if await model.add(words, by: reader) { (newWords, isAdding) = ("", false) }
    }
  }
}

/// A thing, what it is about, and what makes it doubtful. A tap shows the rest.
private struct KnownRow<Detail: View>: View {
  let thing: KnownThing
  let now: Date
  let isOpen: Bool
  let toggle: () -> Void
  @ViewBuilder let detail: Detail

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Button(action: toggle) {
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(MarkedText.attributed(thing.value)).exactly().font(Letters.message.medium)
            .strikethrough(thing.isForgotten).foregroundStyle(Tint.ink)
          if let about = MemoryWords.about(thing) {
            Text(MarkedText.attributed(about)).font(Letters.second).foregroundStyle(Tint.text2)
          }
          let marks = MemoryWords.marks(thing, now: now)
          if !marks.isEmpty {
            Text(verbatim: marks.joined(separator: " · ")).font(Letters.small)
              .foregroundStyle(Tint.text2)
          }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
      }
      .buttonStyle(RowStyle())
      .accessibilityElement(children: .combine)
      .accessibilityValue(isOpen ? "Open" : "")
      .accessibilityHint(isOpen ? "" : "Shows where it is from and who knows it")
      .accessibilityIdentifier("memory.\(thing.ref)")
      if isOpen { detail }
    }
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
  }
}
