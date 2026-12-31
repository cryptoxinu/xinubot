import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol

/// One page from the picker to the last answer. There is no field on it.
struct ImportPage: View {
  @State private var model: ImportModel
  @State private var picks = false
  @State private var showsWhy = false
  private let stage: Stage
  private let dropped: URL?
  @Environment(\.dismiss) private var dismiss
  /// There when this is a page in the window of the Mac.
  @Environment(Desk.self) private var desk: Desk?

  init(model: ImportModel, stage: Stage, dropped: URL? = nil) {
    _model = State(initialValue: model)
    self.stage = stage
    self.dropped = dropped
  }

  var body: some View {
    SidePage("Your earlier assistant", id: "import", isSheet: desk == nil) {
      content.padding(.top, Space.l)
    } buttons: {
      buttons
    }
    .fileImporter(isPresented: $picks, allowedContentTypes: [.folder, .zip]) { picked in
      guard case .success(let url) = picked else { return }
      Task { await model.take(url) }
    }
    .task {
      // The page has come for the picker, so nobody has to ask for it once more.
      guard model.step == .picking else { return }
      if let dropped { return await model.take(dropped) }
      // The system opens no picker over a sheet that still moves.
      if Compat.isPhone { try? await Task.sleep(for: .milliseconds(500)) }
      picks = true
    }
    .rereads(model.workspace, stage) { await model.read() }
    .task(id: model.list?.conversations?.state == .reading) { await model.followChats() }
  }

  private func close() { if let desk { desk.back() } else { dismiss() } }

  @ViewBuilder private var content: some View {
    switch model.step {
    case .picking:
      Hero(.app, title: Text(ImportWords.pick), line: Text(ImportWords.promise))
    case .looking:
      Hero(.app, state: .working, title: Text(ImportWords.looks), line: Text(ImportWords.promise))
        .accessibilityIdentifier("import.looking")
    case .found(let found): self.found(found)
    case .reading:
      Hero(.app, state: .working, title: Text(ImportWords.reads), line: Text(ImportWords.readsOn))
        .accessibilityIdentifier("import.reading")
    case .list:
      if let list = model.list { ImportListView(list: list, model: model) }
    case .failed(let problem):
      Hero(.app, state: .asleep, title: Text(verbatim: problem))
        .accessibilityIdentifier("import.failed")
    }
  }

  @ViewBuilder private var buttons: some View {
    if let problem = model.problem {
      FootLine(Text(verbatim: problem), isDanger: true, id: "import.problem") {}
    }
    switch model.step {
    case .picking, .failed:
      Pill("Choose the folder", size: .large, id: "import.pick") { picks = true }
      PasteButton(payloadType: String.self) { words in
        guard let text = words.first else { return }
        Task { @MainActor in await model.take(pasted: text) }
      }
      .pasteLook().accessibilityIdentifier("import.paste")
      .accessibilityHint("What it answered when you asked what it knows about you")
    case .looking: WordButton("Not now", id: "import.close") { close() }
    case .found(let found):
      if !found.isEmpty { BigPill("Import", id: "import.go") { await model.bringOver() } }
      WordButton("Not now", id: "import.not_now") { close() }
    case .reading:
      if model.importId != nil {
        Pill("Stop", .danger, size: .large, id: "import.stop") { Task { await model.stop() } }
      }
    case .list:
      if model.count > 0 {
        BigPill(ImportWords.keep(model.count), id: "import.keep") { await model.keep() }
          .disabled(model.isBusy || !model.workspace.link.isLive)
      }
      if let id = model.importId, model.list?.holdsAnything == true, model.workspace.canApprove {
        WordButton(ImportWords.takeBack, .danger, id: "import.take_back") {
          Task { await stage.perform(MessageAct.purge(id), card: nil) }
        }
        .disabled(model.isBusy || !model.workspace.link.isLive)
      }
    }
  }

  // MARK: What was found

  private func found(_ found: ImportFound) -> some View {
    VStack(alignment: .leading, spacing: Space.l) {
      Hero(
        .app, state: .done, title: Text(verbatim: ImportWords.found(found)),
        line: Text(ImportWords.promise)
      )
      .accessibilityIdentifier("import.found")
      if let count = ImportWords.notRead(found.notRead) {
        VStack(alignment: .leading, spacing: 0) {
          FootLine(Text(verbatim: "\(count).")) {
            FootButton(showsWhy ? "Hide" : "Why", id: "import.why") { showsWhy.toggle() }
          }
          if showsWhy {
            LazyVStack(alignment: .leading, spacing: 0) {
              ForEach(found.skipped) { file in
                TileRow(
                  "doc", title: Text(MarkedText.attributed(file.source)).exactly(),
                  line: Text(verbatim: ImportWords.why(file.reason))
                )
                .padding(.vertical, Space.ten)
              }
            }
            .padding(.horizontal, Space.page)
            .accessibilityElement(children: .contain).accessibilityIdentifier("import.skipped")
          }
        }
      }
    }
  }
}

/// What can be kept: the lines with their ticks, those that need a look of their own, and then all that works here.
private struct ImportListView: View {
  let list: ImportList
  let model: ImportModel

  var body: some View {
    // An import of many hundred lines draws only those in sight.
    LazyVStack(alignment: .leading, spacing: 0) {
      if list.isDone {
        Hero(
          .app, state: .done, title: Text("Nothing waits any more"),
          line: Text(verbatim: ImportWords.kept(list.kept)))
      } else if list.kept > 0 {
        Text(verbatim: ImportWords.kept(list.kept)).font(Letters.second)
          .foregroundStyle(Tint.text2).padding(.horizontal, Space.page)
          .accessibilityIdentifier("import.kept")
      }
      conversations
      ForEach(groups) { group in
        GroupLabel("\(ImportWords.knew(by: group.bot))")
        ForEach(group.lines, id: \.proposalId) { line in
          VStack(alignment: .leading, spacing: 0) {
            // All of it, as the one tap keeps what is ticked here.
            AnswerRow(
              Text(MarkedText.attributed(line.text)).exactly(),
              line: Text(MarkedText.attributed(ImportWords.below(line))).exactly(),
              isPicked: model.ticked.contains(line.proposalId),
              id: "import.line.\(line.proposalId)"
            ) {
              model.toggle(line)
            }
            WholeLine(line: line, model: model)
          }
          .padding(.horizontal, Space.page)
        }
      }
      alone
      work
    }
    .disabled(!model.workspace.link.isLive)
  }

  /// One line for all of them, ticked from the start.
  @ViewBuilder private var conversations: some View {
    if let chats = list.conversations {
      let title = Text(
        verbatim: ImportWords.conversations(chats.count, from: chats.from, to: chats.to))
      let line = Text(verbatim: ImportWords.below(chats))
      GroupLabel("Earlier conversations")
      if chats.canBeKept {
        AnswerRow(title, line: line, isPicked: model.keepsChats, id: "import.conversations") {
          model.toggleChats()
        }
        .padding(.horizontal, Space.page)
      } else {
        TileRow("text.bubble", title: title, line: line)
          .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
          .accessibilityElement(children: .combine)
          .accessibilityIdentifier("import.conversations.state")
      }
    }
  }

  private struct Group: Identifiable {
    let bot: String?
    var lines: [ImportedLine]
    var id: String { bot ?? "" }
  }
  /// By the bot that knew it, in the order of the files.
  private var groups: [Group] {
    list.known.filter(\.isPlain).reduce(into: []) { all, line in
      if let at = all.firstIndex(where: { $0.bot == line.bot }) {
        all[at].lines.append(line)
      } else {
        all.append(Group(bot: line.bot, lines: [line]))
      }
    }
  }

  // MARK: What is answered line by line

  @ViewBuilder private var alone: some View {
    let lines = list.known.filter { !$0.isPlain }
    if !lines.isEmpty {
      GroupLabel("Look at these yourself")
      ForEach(lines, id: \.proposalId) { line in
        ImportRow(
          id: line.proposalId, title: line.text,
          lines: [
            line.contradicts.map { ImportWords.against($0.text) },
            line.sensitive == true ? "Sensitive" : nil, line.source,
          ], notes: line.notes,
          yes: line.contradicts == nil ? "Keep" : "Replace", isBusy: model.isBusy
        ) {
          await model.answer(line.proposalId, .accept, replaces: line.contradicts != nil)
        } no: {
          await model.answer(line.proposalId, .reject)
        }
        WholeLine(line: line, model: model).padding(.horizontal, Space.page)
      }
    }
  }

  // MARK: What works here once it is taken

  @ViewBuilder private var work: some View {
    let bots = list.bots.filter { $0.state == .open }
    if !bots.isEmpty {
      GroupLabel("Bots")
      ForEach(bots, id: \.proposalId) { bot in
        ImportRow(
          id: bot.proposalId, title: bot.name, lines: [ImportWords.brings(bot)], notes: bot.notes,
          yes: "Add", isBusy: model.isBusy || !model.workspace.canApprove
        ) {
          await model.sign(bot.proposalId)
        } no: {
          await model.answer(bot.proposalId, .reject)
        }
      }
    }
    rows("Tasks", list.tasks)
    rows("Routines", list.routines)
    rows("People", list.people)
  }

  @ViewBuilder private func rows(_ title: LocalizedStringKey, _ all: [ImportedWork]) -> some View {
    let open = all.filter { $0.state == .open }
    if !open.isEmpty {
      GroupLabel(title)
      ForEach(open, id: \.proposalId) { one in
        let first = one.waitsFor.map { slug in
          list.bots.first { $0.slug == slug }?.name ?? Words.space(slug)
        }
        ImportRow(
          id: one.proposalId, title: one.name,
          lines: [one.when, one.text, first.map(ImportWords.waits)], notes: one.notes, yes: "Add",
          isBusy: model.isBusy, waits: first != nil
        ) {
          await model.answer(one.proposalId, .accept)
        } no: {
          await model.answer(one.proposalId, .reject)
        }
      }
    }
  }
}

/// The rest of a line that is too long for the list.
private struct WholeLine: View {
  let line: ImportedLine
  let model: ImportModel

  var body: some View {
    if let whole = model.wholes[line.proposalId] {
      VStack(alignment: .leading, spacing: Space.s) {
        if HomeWords.files(whole).isEmpty {
          WholeChange(text: whole)
        } else {
          FilesDiff(diff: whole, path: "") { slug in
            model.list?.bots.first { $0.slug == slug }?.name ?? Words.space(slug)
          }
        }
      }
      .padding(.bottom, Space.m)
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("import.whole.\(line.proposalId)")
    } else if line.isCut == true {
      QuietAction(to: Text("Show all of it"), id: "import.open.\(line.proposalId)") {
        Task { await model.open(line) }
      }
      .padding(.bottom, Space.m)
    }
  }
}

/// One thing with its own yes and no. Its words come from the files of somebody else, so none is read as Markdown.
private struct ImportRow: View {
  let id: ProposalId
  let title: String
  let lines: [String?]
  var notes: [String] = []
  let yes: LocalizedStringKey
  var isBusy = false
  /// Another thing has to be taken first.
  var waits = false
  let take: () async -> Void
  let no: () async -> Void

  private var below: [String] { (lines.compactMap(\.self) + notes).filter { !$0.isEmpty } }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(MarkedText.attributed(title)).font(Letters.message.medium).foregroundStyle(Tint.ink)
        ForEach(Array(below.enumerated()), id: \.offset) { _, words in
          Text(MarkedText.attributed(words)).font(Letters.second).foregroundStyle(Tint.text2)
            .lineLimit(4)
        }
      }
      .exactly().fixedSize(horizontal: false, vertical: true)
      HStack(spacing: Space.m) {
        if !waits {
          Pill(yes, .pale, size: .small, id: "import.take.\(id)") { Task { await take() } }
        }
        WordButton("Leave it", id: "import.leave.\(id)") { Task { await no() } }
      }
      .disabled(isBusy)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    .accessibilityElement(children: .contain).accessibilityIdentifier("import.row.\(id)")
  }
}
