import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

struct LibraryPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: LibraryModel
  @State private var selection: LibrarySelection
  @FocusState private var typing: Bool

  init(
    workspace: Workspace, roster: RosterModel, stage: Stage, bot: Slug?,
    selection: LibrarySelection? = nil, go: @escaping (Place) -> Void
  ) {
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    self.go = go
    _model = State(initialValue: LibraryModel(host: workspace))
    _selection = State(initialValue: selection ?? LibrarySelection(bot: bot, roster: roster))
  }

  // Picture windows borrow the same preloaded model across sizes and colour schemes.
  private var isPicture = false

  #if DEBUG
    init(pictureOf model: LibraryModel, roster: RosterModel, stage: Stage) {
      let selection = LibrarySelection(bot: model.search?.bot, roster: roster)
      if let space = model.search?.space { selection.scope = .space(space) }
      selection.words = model.search?.words ?? ""
      self.init(
        workspace: roster.workspace, roster: roster, stage: stage, bot: model.search?.bot,
        selection: selection
      ) { _ in }
      _model = State(initialValue: model)
      isPicture = true
    }
  #endif

  struct Request: Equatable {
    let search: LibrarySearch
    let live: Bool
    let available: Bool

    @MainActor init(selection: LibrarySelection, roster: RosterModel) {
      search = selection.search(in: roster)
      live = roster.workspace.link.isLive
      available = search.bot.map { roster.entry($0) != nil } ?? true
    }

    @MainActor func read(into model: LibraryModel) async {
      guard !Task.isCancelled else { return }
      guard live, available, search.words.unicodeScalars.count <= LibraryPage.limit else {
        model.clear()
        return
      }
      // Names and membership can change while the owner is looking at the same search.
      if model.search?.folder == search.folder, model.search?.words == search.words {
        return await model.read(search, keepingPages: true)
      }
      model.clear()
      if !search.words.isEmpty {
        try? await Task.sleep(for: .milliseconds(250))
      }
      await model.read(search)
    }
  }

  private var bot: Slug? { selection.scope.bot }

  var body: some View {
    let request = Request(selection: selection, roster: roster)
    SidePage("Library", id: "library", isList: true) {
      LazyVStack(alignment: .leading, spacing: 0) {
        picker
        SearchField(
          text: $selection.words, isTyping: $typing, in: .page, id: "library.search",
          label: "Search Library, \(selection.scope.label(in: roster))"
        )
        .padding(.horizontal, Space.l).padding(.vertical, Space.s)
        if !request.live {
          Hero(
            face ?? .app, state: .asleep, title: Text("Your Mac cannot be reached"),
            line: Text("The library will open when it’s back.")
          )
          .padding(.top, Space.xl).accessibilityIdentifier("library.offline")
        } else if request.search.words.unicodeScalars.count > Self.limit {
          Text("Search with up to 255 characters.").font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page)
        } else if request.available
          && (model.search != request.search || (model.isEmpty && !model.reading.isEmpty))
        {
          ComingRows("Looking in the library")
        } else if !request.available
          || (model.isEmpty && model.problems.isEmpty && model.next.isEmpty)
        {
          let empty = !request.available || request.search.words.isEmpty
          Hero(
            face ?? .app, title: Text(empty ? "Nothing here yet" : "Nothing matches"),
            line: Text(empty ? "Choose another bot or space." : "Try another name or word.")
          )
          .padding(.top, Space.xl).accessibilityIdentifier("library.empty")
        } else {
          results
        }
      }
      .padding(.top, Space.l)
    }
    .task(id: request) {
      if !isPicture { await request.read(into: model) }
    }
    .onChange(of: workspace.news.library) { before, now in
      guard !isPicture, request.available else { return }
      Task { await model.refresh(from: before, to: now) { roster.threads[$0]?.thread } }
    }
    .onDisappear { if !isPicture { model.clear() } }
    .refreshable { await model.refresh() }
  }

  private static let limit = 255
  private var face: BotFace? { bot.flatMap { roster.entry($0)?.face } }

  private var picker: some View {
    let title = selection.scope.name(in: roster)
    return Sentence {
      Text(bot == nil ? "In" : "For")
      InlinePill(title, bot: face, id: "library.scope") {
        Section("Spaces") {
          ForEach(roster.spaces(of: nil), id: \.self) { slug in
            Button(Words.space(slug)) { selection.scope = .space(slug) }
          }
        }
        Section("Bots") {
          ForEach(roster.entries) { entry in
            Button(entry.face.name) { selection.scope = .bot(entry.id) }
          }
        }
      }
      .accessibilityLabel(Text(verbatim: selection.scope.label(in: roster)))
      .accessibilityHint("Choose a bot or space")
    }
    .font(Letters.lead).foregroundStyle(Tint.ink).padding(.horizontal, Space.page)
  }

  @ViewBuilder private var results: some View {
    group(.notes, "Notes", empty: model.notes.isEmpty) {
      ForEach(model.notes) { note in
        Button {
          go(note.place)
        } label: {
          ListRow(Text(verbatim: note.filename), isWhole: true) { Tile("note.text") }
            .multilineTextAlignment(.leading)
        }
        .buttonStyle(RowStyle()).accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: note.spokenName(in: roster)))
        .accessibilityIdentifier("library.note")
      }
    }
    let title = face.map { TaskWords.title($0.name) } ?? "What bots can do"
    group(.abilities, "\(title)", empty: model.abilities.isEmpty) {
      ForEach(model.abilities) { item in
        if let face = roster.entry(item.bot)?.face {
          Button {
            Task { await stage.perform(item.open(face), card: nil) }
          } label: {
            ListRow(
              Text(MarkedText.attributed(item.row.title)),
              line: Text(MarkedText.attributed("\(face.name) · \(item.row.line)"))
            ) { Avatar(face, size: Size.Avatar.sentence) }
            .multilineTextAlignment(.leading)
          }
          .buttonStyle(RowStyle()).accessibilityElement(children: .combine)
          .accessibilityIdentifier("library.ability")
        }
      }
    }
    group(.tasks, "Tasks", empty: model.tasks.isEmpty, more: "More tasks") {
      ForEach(model.tasks) { task in
        LibraryTaskRow(task: task, roster: roster, go: go)
      }
    }
    group(.files, "Files", empty: model.files.isEmpty, more: "More files") {
      ForEach(model.files) { item in
        VStack(alignment: .leading, spacing: Space.s) {
          LibraryFileView(file: item.file, stage: stage)
          let row = item.record
          let source = bot == nil ? roster.name(of: row.bot) : Words.space(row.space)
          Text(
            verbatim:
              "\(source) · \(Words.moment(Date(millis: row.createdAt), now: workspace.now()))"
          )
          .font(Letters.small).foregroundStyle(Tint.text2)
        }
        .padding(.horizontal, Space.l).padding(.vertical, Space.s)
        .accessibilityElement(children: .contain).accessibilityIdentifier("library.file")
      }
    }
  }

  @ViewBuilder private func group<Rows: View>(
    _ part: LibraryModel.Part, _ title: LocalizedStringKey, empty: Bool,
    more: LocalizedStringKey? = nil, @ViewBuilder rows: () -> Rows
  ) -> some View {
    if !empty || model.problems[part] != nil || model.next[part] != nil
      || model.reading.contains(part)
    {
      GroupLabel(title)
      rows()
      if model.reading.contains(part) {
        Text("Looking…").font(Letters.second).foregroundStyle(Tint.text2)
          .padding(.horizontal, Space.page)
      } else if let problem = model.problems[part] {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
          .padding(.horizontal, Space.page)
        QuietAction(.tryNow, words: "Try again", id: "library.retry.\(part)") {
          Task { await model.more(part) }
        }
        .padding(.horizontal, Space.page)
      } else if let more, model.next[part] != nil {
        WordButton(more, .ink, id: "library.more.\(part)") {
          Task { await model.more(part) }
        }
        .padding(.horizontal, Space.page)
      }
    }
  }
}

struct LibraryFileView: View {
  let file: ShownFile
  let stage: Stage

  var body: some View {
    if file.isPicture {
      PictureStrip(files: [file], stage: stage)
      Text(MarkedText.attributed(file.name)).exactly().font(Letters.message).foregroundStyle(
        Tint.ink
      )
      .fixedSize(horizontal: false, vertical: true)
    } else {
      FileRow(file: file, stage: stage, inLibrary: true).card
    }
  }
}

extension LibraryAbility {
  @MainActor func open(_ face: BotFace) -> ActionEffect {
    CanDoSurface.open(face, task: row.name)
  }
}

/// A task can exist without a talk. Its full request and answer are always available here.
private struct LibraryTaskRow: View {
  let task: LibraryTask
  let roster: RosterModel
  let go: (Place) -> Void
  @State private var expanded = false

  var body: some View {
    let row = task.record
    let from = row.fromBot.map { "From \(roster.name(of: $0))" }
    let to = row.toBot.map { "For \(roster.name(of: $0))" }
    let line = [task.state, from, to, Words.space(row.space)].compactMap { $0 }.joined(
      separator: " · ")
    Button {
      expanded.toggle()
    } label: {
      ListRow(
        Text(MarkedText.attributed(row.title)), line: Text(verbatim: line), isWhole: expanded,
        isBeside: true
      ) {
        Tile("checklist")
      } end: {
        Image(systemName: expanded ? "chevron.down" : "chevron.right").accessibilityHidden(true)
      }
      .multilineTextAlignment(.leading)
    }
    .buttonStyle(RowStyle()).accessibilityElement(children: .combine)
    .accessibilityValue(expanded ? "Expanded" : "Collapsed")
    .accessibilityHint(expanded ? "Hides task details" : "Shows task details")
    .accessibilityIdentifier("library.task")
    if expanded {
      VStack(alignment: .leading, spacing: Space.s) {
        Text(Words.moment(Date(millis: row.createdAt), now: roster.workspace.now()))
          .font(Letters.small).foregroundStyle(Tint.text2)
        if !task.detail.isEmpty {
          Text(MarkedText.attributed(task.detail)).font(Letters.message).foregroundStyle(Tint.ink)
            .fixedSize(horizontal: false, vertical: true)
        }
        if let thread = row.threadId, roster.threads[thread] != nil {
          QuietAction(to: Text("Open talk"), id: "library.talk") { go(.thread(thread)) }
        }
      }
      .padding(.horizontal, Space.page).padding(.bottom, Space.s)
      .accessibilityElement(children: .contain).accessibilityIdentifier("library.task.detail")
    }
  }
}
