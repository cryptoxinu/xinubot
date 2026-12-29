import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// Where a line comes from, as it reads now.
enum WikiSourceSurface: Surface {
  static let id = "wiki_source"
  static let opensAsPage = true
  static func route(_ source: WikiSourceId, in space: Slug) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["source": source, "space": space])
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let workspace = context.stage.host as? Workspace, let source = parameters["source"],
      let space = parameters["space"]
    {
      WikiSourcePage(WikiSourceModel(source, in: space, workspace, context.stage))
    }
  }
}

struct WikiSourcePage: View {
  @State private var model: WikiSourceModel

  init(_ model: WikiSourceModel) { _model = State(initialValue: model) }

  private var isLive: Bool { model.workspace.link.isLive }

  var body: some View {
    SidePage("Source", id: "wiki_source") {
      VStack(alignment: .leading, spacing: Space.l) {
        if model.removed != nil {
          say(
            "It is taken out. The pages that it was worked into hide what may rest on it, and are written again without it.",
            id: "wiki_source.removed")
        } else if let source = model.source {
          WikiSourceBody(source: source, now: model.workspace.now()) {
            model.stage.go(WikiPageSurface.route($0, in: model.space))
          }
          if source.canBePlaced, !model.others.isEmpty { place }
        } else if model.isGone {
          say("This source is not here any more.", id: "wiki_source.gone")
        } else if let problem = model.problem, isLive {
          WikiProblem(problem) { await model.read() }
        } else if isLive {
          ComingRows("The source is on its way")
        }
      }
      .padding(.top, Space.l)
    } buttons: {
      if model.removed != nil {
        QuietAction(.bringBack, id: "wiki_source.bring_back") {
          Task { await model.bringBack() }
        }
        .disabled(!isLive || model.isBusy)
      } else if model.source != nil {
        Pill("Take it out", .pale, size: .large, id: "wiki_source.forget") {
          Task { await model.forget() }
        }
        .disabled(!isLive || model.isBusy)
      }
      if model.source != nil, model.stage.catalog.hasSurface(MessageAct.purgeSheet) {
        WordButton("Delete for good", .danger, id: "wiki_source.purge") {
          Task { await model.stage.perform(MessageAct.purge(model.id), card: nil) }
        }
        .disabled(!isLive)
      }
    }
    .rereads(model.workspace, model.stage) { await model.read() }
  }

  private var place: some View {
    Sentence {
      Text("Put it on the page of")
      InlinePill("…", id: "wiki_source.place") {
        ForEach(model.others, id: \.id) { page in
          Button(page.title) { Task { await model.put(on: page.id) } }
        }
      }
    }
    .font(Letters.message).foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.page)
    .disabled(!isLive || model.isBusy)
  }

  private func say(_ words: LocalizedStringKey, id: String) -> some View {
    Text(words).font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page).accessibilityIdentifier(id)
  }
}

/// Whose it is, what it says, and the pages it is worked into. It comes from outside, so none of it is read as Markdown.
struct WikiSourceBody: View {
  let source: WikiSourceView
  let now: Date
  let open: (WikiPageId) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      VStack(alignment: .leading, spacing: Space.xs) {
        Text(address: MarkedText.attributed(title)).font(Letters.heading)
          .foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
        Text(address: MarkedText.attributed(line)).font(Letters.second)
          .foregroundStyle(Tint.text2)
      }
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page)
      if source.changed {
        note("It has changed since the page was written.")
      }
      switch source.state {
      case .fetching: note("Your Mac is still opening it.")
      case .present:
        Text(MarkedText.attributed(source.text ?? "")).exactly().font(Letters.message)
          .foregroundStyle(Tint.ink).textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(Space.card).ground(.card).padding(.horizontal, Space.page)
          .accessibilityIdentifier("wiki_source.text")
      case .gone, .unknown:
        note("It is no longer there. What the page says rests on what it said then.")
      }
      VStack(alignment: .leading, spacing: 0) {
        if source.pages.isEmpty {
          note("It is on no page yet.")
        } else {
          GroupLabel("On these pages")
          ForEach(source.pages, id: \.id) { row in
            WikiPageLine(row: row, now: now) { open(row.id) }
          }
        }
      }
    }
  }

  private var title: String {
    source.title ?? WikiWords.origin(source.kind, title: nil, by: source.by)
  }

  /// "Mail from Kim Ash, 3 May, in sam@example.com"
  private var line: String {
    let who =
      source.title == nil || source.kind == .added
      ? nil : WikiWords.origin(source.kind, title: nil, by: source.by)
    let from = source.from.map { source.kind == .added ? $0 : "in \($0)" }
    return [who, Words.when(Date(millis: source.at), now: now), from].compactMap(\.self)
      .joined(separator: ", ")
  }

  private func note(_ words: LocalizedStringKey) -> some View {
    Text(words).font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true).padding(.horizontal, Space.page)
  }
}
