import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// One page of the wiki: on a person, a company or a project.
enum WikiPageSurface: Surface {
  static let id = "wiki_page"
  static let opensAsPage = true
  static func route(_ page: WikiPageId, in space: Slug) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["page": page, "space": space])
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let workspace = context.stage.host as? Workspace, let page = parameters["page"],
      let space = parameters["space"]
    {
      WikiSubjectPage(WikiPageModel(page, in: space, workspace, context.stage))
    }
  }
}

struct WikiSubjectPage: View {
  @State private var model: WikiPageModel
  @State private var asking: WikiAsk?
  @State private var opened: WikiLineId?

  init(_ model: WikiPageModel) { _model = State(initialValue: model) }

  private var isLive: Bool { model.workspace.link.isLive }
  private var canPurge: Bool { model.stage.catalog.hasSurface(MessageAct.purgeSheet) }

  var body: some View {
    SidePage("Wiki", id: "wiki_page") {
      VStack(alignment: .leading, spacing: Space.l) {
        if !isLive {
          Text("Your Mac cannot be reached. You can change something here when it is back.")
            .font(Letters.second).foregroundStyle(Tint.text2).padding(.horizontal, Space.page)
            .accessibilityIdentifier("wiki_page.offline")
        }
        if let page = model.page {
          WikiPageHead(page: page, now: model.workspace.now())
          WikiPageBody(
            page: page, now: model.workspace.now(), canPurge: canPurge,
            isIdle: isLive && !model.isBusy, opened: $opened, act: perform)
        } else if model.isGone {
          Text(
            model.removed == nil
              ? "This page is not here any more."
              : "This page is taken out. Nothing is written on it, and no bot reads it."
          )
          .font(Letters.second).foregroundStyle(Tint.text2).padding(.horizontal, Space.page)
          .accessibilityIdentifier("wiki_page.gone")
        } else if let problem = model.problem, isLive {
          WikiProblem(problem) { await model.read() }
        } else if isLive {
          ComingRows("This page is on its way")
        }
      }
      .padding(.top, Space.l)
    } buttons: {
      if let removed = model.removed {
        FootLine(Text(verbatim: removed.words), id: "wiki_page.removed") {
          FootButton("Undo", id: "wiki_page.undo") {
            Task { await model.bringBack(removed.undo) }
          }
        }
        .disabled(!isLive || model.isBusy)
      }
    } tools: {
      if let page = model.page { more(page).disabled(!isLive || model.isBusy) }
    }
    .rereads(model.workspace, model.stage) { await model.read() }
    .wikiAsks($asking, adding: WikiAdding(space: model.space, workspace: model.workspace)) {
      ask, words in
      switch ask {
      case .correct(let line):
        try await model.correct(line, to: words)
        opened = nil
      case .alias: try await model.change("alias", words)
      case .domain: try await model.change("domain", words)
      case .rename: try await model.change("title", words)
      case .start, .add: break
      }
    } done: {
      await model.read()
    }
  }

  private func more(_ page: WikiPageView) -> some View {
    MoreMenu(id: "wiki_page.more") {
      Button("Add a file or a web page", systemImage: "plus") { asking = .add(page.id) }
      // A person is called what the owner's contacts say.
      if page.kind != .person {
        Button("Rename", systemImage: "pencil") { asking = .rename(page.title) }
      }
      if page.kind == .project {
        Button("Add another name", systemImage: "text.badge.plus") { asking = .alias }
      }
      if page.kind == .company {
        Button("Add a mail address of theirs", systemImage: "at") { asking = .domain }
      }
      if page.lines.isEmpty, page.kind == .project {
        Button("It is a company", systemImage: "building.2") {
          Task { await model.become(.company) }
        }
      } else if page.lines.isEmpty, page.kind == .company {
        Button("It is a project", systemImage: "folder") {
          Task { await model.become(.project) }
        }
      }
      Divider()
      Button("Take this page out", systemImage: "eye.slash") {
        Task { await model.forgetPage() }
      }
      if canPurge {
        Button("Delete for good", systemImage: "trash", role: .destructive) { purge(page.id) }
      }
    }
  }

  private func purge(_ ref: String) {
    Task { await model.stage.perform(MessageAct.purge(ref), card: nil) }
  }

  private func perform(_ act: WikiPageAct) {
    switch act {
    case .correct(let line): asking = .correct(line)
    case .forget(let line): Task { await model.forget(line) }
    case .bringBack(let undo): Task { await model.bringBack(undo) }
    case .purge(let ref): purge(ref)
    case .source(let id): model.stage.go(WikiSourceSurface.route(id, in: model.space))
    case .page(let id): model.stage.go(WikiPageSurface.route(id, in: model.space))
    }
  }
}

enum WikiPageAct {
  case correct(WikiLine)
  case forget(WikiLine)
  case bringBack(TombstoneId)
  case purge(String)
  case source(WikiSourceId)
  case page(WikiPageId)
}

struct WikiPageHead: View {
  let page: WikiPageView
  let now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(address: MarkedText.attributed(page.title)).font(Letters.title)
        .foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
      Text(address: MarkedText.attributed(line)).font(Letters.second).foregroundStyle(Tint.text2)
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(.horizontal, Space.page)
    .accessibilityElement(children: .combine).accessibilityIdentifier("wiki_page.head")
  }

  /// "Company, also firm.example. Written yesterday."
  private var line: String {
    let names = page.aliases.filter { $0 != page.title }
    let also = names.isEmpty ? "" : ", also \(names.joined(separator: ", "))"
    let when = page.writtenAt.map { " \(WikiWords.written($0, now: now).capitalizedFirst)." } ?? ""
    return "\(WikiWords.kind(page.kind))\(also).\(when)"
  }
}

extension String {
  fileprivate var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

/// What the owner knows first, then what the bots wrote, each line with where it comes from.
struct WikiPageBody: View {
  let page: WikiPageView
  let now: Date
  let canPurge: Bool
  let isIdle: Bool
  @Binding var opened: WikiLineId?
  let act: (WikiPageAct) -> Void

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      if page.held != nil { held.padding(.bottom, Space.s) }
      if let next = page.next {
        GroupLabel("Next")
        plain(next).accessibilityIdentifier("wiki_page.next")
      }
      if !page.known.isEmpty {
        GroupLabel("What you told your bots")
        ForEach(page.known, id: \.self) { plain($0) }
      }
      if page.lines.isEmpty, page.held == nil {
        Text(verbatim: "\(page.waits ?? "Nothing stands here yet").").font(Letters.second)
          .foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, Space.page).padding(.top, Space.s)
          .accessibilityIdentifier("wiki_page.waits")
      }
      ForEach(WikiWords.parts(page.lines), id: \.name) { part in
        GroupLabel("\(WikiWords.section(part.name))")
        ForEach(part.lines, id: \.id) { line in
          WikiLineRow(
            line: line,
            sources: line.sources.compactMap { id in
              page.sources.first { $0.id == id }
            }, now: now, isOpen: opened == line.id, isIdle: isIdle
          ) {
            opened = opened == line.id ? nil : line.id
          } act: {
            act($0)
          }
        }
      }
      if !page.related.isEmpty {
        GroupLabel("Related")
        ForEach(page.related, id: \.id) { row in
          WikiPageLine(row: row, now: now) { act(.page(row.id)) }
        }
      }
    }
  }

  private func plain(_ words: String) -> some View {
    Text(MarkedText.attributed(words)).exactly().font(Letters.message).foregroundStyle(Tint.ink)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.page).padding(.vertical, Space.s)
  }

  /// Lines may rest on what was forgotten, so they are hidden until the owner takes that back or deletes it.
  private var held: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(
        "Some lines are hidden, because they may rest on something you had forgotten. The rest is written again at night."
      )
      .font(Letters.second).foregroundStyle(Tint.ink)
      ForEach(page.forgotten ?? [], id: \.tombstoneId) { one in
        VStack(alignment: .leading, spacing: Space.xs) {
          Text(verbatim: WikiWords.forgotten(one, now: now)).font(Letters.second)
            .foregroundStyle(Tint.text2)
          Abreast(alignment: .center, spacing: Space.m) {
            QuietAction(.bringBack, id: "wiki_page.bring_back") { act(.bringBack(one.tombstoneId)) }
            if canPurge {
              WordButton("Delete for good", .danger, id: "wiki_page.purge") {
                act(.purge(one.sourceId))
              }
            }
          }
          .disabled(!isIdle)
        }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.card).ground(.card).padding(.horizontal, Space.page)
    .accessibilityElement(children: .contain).accessibilityIdentifier("wiki_page.held")
  }
}

/// A line with whose words it is. A tap opens what the owner can do with it, and where it comes from.
struct WikiLineRow: View {
  let line: WikiLine
  let sources: [WikiSourceRow]
  let now: Date
  let isOpen: Bool
  let isIdle: Bool
  let open: () -> Void
  let act: (WikiPageAct) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Button(action: open) {
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(MarkedText.attributed(line.text)).exactly().font(Letters.message)
            .foregroundStyle(Tint.ink)
          if let under = WikiWords.under(line) {
            Text(MarkedText.attributed(under)).exactly().font(Letters.small)
              .foregroundStyle(Tint.text2)
          }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .buttonStyle(RowStyle())
      .accessibilityElement(children: .combine)
      .accessibilityHint(isOpen ? "Closes it" : "Shows where it comes from")
      .accessibilityIdentifier("wiki.line")
      if isOpen {
        ForEach(sources, id: \.id) { source in
          QuietAction(
            to: Text(MarkedText.attributed(WikiWords.source(source, now: now))).exactly(),
            id: "wiki.line.source"
          ) { act(.source(source.id)) }
        }
        Abreast(alignment: .center, spacing: Space.s) {
          Pill("Correct", symbol: "pencil", size: .small, id: "wiki.line.correct") {
            act(.correct(line))
          }
          Pill("Take out", .pale, size: .small, id: "wiki.line.forget") { act(.forget(line)) }
        }
        .disabled(!isIdle)
      }
    }
    .padding(.horizontal, isOpen ? Space.m : Space.page).padding(.vertical, Space.ten)
    .background { if isOpen { Color.clear.ground(.marked) } }
    .padding(.horizontal, isOpen ? Space.s : 0)
    .accessibilityElement(children: .contain)
  }
}
