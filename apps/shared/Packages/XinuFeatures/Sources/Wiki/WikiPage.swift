import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// The wiki of a space: the pages that the bots keep on the owner's people, companies and projects.
enum WikiSurface: Surface {
  static let id = "wiki"
  static let opensAsPage = true
  static func route(_ space: Slug) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["space": space])
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let workspace = context.stage.host as? Workspace {
      WikiPage(
        WikiModel(
          workspace, context.stage, space: parameters["space"] ?? SignInFlow.usualSpaces[0]))
    }
  }
}

struct WikiPage: View {
  @State private var model: WikiModel
  @State private var asking: WikiAsk?
  @FocusState private var isTyping: Bool

  init(_ model: WikiModel) { _model = State(initialValue: model) }

  private var isLive: Bool { model.workspace.link.isLive }

  var body: some View {
    SidePage("Wiki", id: "wiki") {
      VStack(alignment: .leading, spacing: Space.l) {
        Sentence {
          Text("What your bots keep on your people and projects in")
          InlinePill(Words.space(model.asked.space), id: "wiki.space") {
            ForEach(SignInFlow.usualSpaces, id: \.self) { space in
              Button(Words.space(space)) { model.asked = .init(space: space) }
            }
          }
        }
        .font(Letters.lead).foregroundStyle(Tint.ink)
        .padding(.horizontal, Space.page)
        if !isLive { offline }
        if let answer = model.shown {
          if !model.isSearch {
            WikiState(answer: answer) { act in Task { await perform(act) } }
              .disabled(!isLive || model.isBusy)
          }
          if !answer.pages.isEmpty || model.isSearch { search }
          WikiRows(answer: answer, isSearch: model.isSearch, now: model.workspace.now()) {
            model.stage.go(WikiPageSurface.route($0, in: model.asked.space))
          } source: {
            model.stage.go(WikiSourceSurface.route($0, in: model.asked.space))
          }
        } else if let problem = model.problem, isLive {
          WikiProblem(problem) { await model.read() }
        } else if isLive {
          ComingRows("The pages are on their way")
        }
      }
      .padding(.top, Space.l)
    } buttons: {
      if model.shown != nil {
        Pill("Start a page", size: .large, id: "wiki.start") { asking = .start }
          .disabled(!isLive)
        if model.shown?.kinds.contains(.added) == true {
          WordButton("Add a file or a web page", id: "wiki.add") {
            asking = .add(nil)
          }
          .disabled(!isLive)
        }
      }
    }
    .rereads(model.workspace, model.stage, on: model.workspace.news.rules) { await model.read() }
    .task(id: model.asked) {
      // Each letter is a new question. Only the last one is asked.
      try? await Task.sleep(for: Self.pause)
      if !Task.isCancelled, isLive, !model.isAnswered { await model.read() }
    }
    .wikiAsks($asking, adding: WikiAdding(space: model.asked.space, workspace: model.workspace)) {
      ask, words in
      guard ask == .start else { return }
      let page = try await model.start(words)
      model.stage.go(WikiPageSurface.route(page, in: model.asked.space))
    } bringBack: {
      try await model.bringBack($0)
    } done: {
      await model.read()
    }
  }

  private static let pause: Duration = .milliseconds(250)

  private var search: some View {
    SearchField(text: $model.asked.words, isTyping: $isTyping, in: .page, id: "wiki.search")
      .padding(.horizontal, Space.page)
  }

  private var offline: some View {
    Text("Your Mac cannot be reached. The wiki is kept there, and shows up when it is back.")
      .font(Letters.second).foregroundStyle(Tint.text2)
      .padding(.horizontal, Space.page)
      .accessibilityIdentifier("wiki.offline")
  }

  private func perform(_ act: WikiState.Act) async {
    switch act {
    case .keep(let kinds): await model.keep(from: kinds)
    case .decline(let offer): await model.decline(offer)
    }
  }
}

extension Stage {
  /// A page of the wiki leads to the next one.
  func go(_ route: SurfaceRoute) {
    Task { await perform(.open(surface: route.surface, route.parameters), card: nil) }
  }
}

struct WikiProblem: View {
  let problem: String
  let again: () async -> Void

  init(_ problem: String, again: @escaping () async -> Void) {
    (self.problem, self.again) = (problem, again)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
      QuietAction(.tryNow, id: "wiki.again") { Task { await again() } }
    }
    .padding(.horizontal, Space.page)
  }
}

/// Whether it is kept, from what, and what is offered. Whatever makes it read more is signed.
struct WikiState: View {
  enum Act {
    case keep([WikiKind])
    case decline(WikiOffer)
  }

  let answer: WikiAnswer
  let act: (Act) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if answer.on {
        Sentence {
          Text("Kept from")
          InlinePill(WikiWords.from(answer.kinds), id: "wiki.kinds") {
            ForEach(WikiWords.feeds + WikiWords.own, id: \.self) { kind in
              Button {
                act(.keep(WikiWords.turned(kind, in: answer.kinds)))
              } label: {
                if answer.kinds.contains(kind) {
                  Label(WikiWords.name(kind), systemImage: "checkmark")
                } else {
                  Text(verbatim: WikiWords.name(kind))
                }
              }
            }
            Divider()
            Button("Switch the wiki off", role: .destructive) { act(.keep([])) }
          }
        }
        .font(Letters.message).foregroundStyle(Tint.ink)
        if let night = WikiWords.night(answer.night) {
          Text(verbatim: night).font(Letters.second).foregroundStyle(Tint.text2)
            .accessibilityIdentifier("wiki.night")
        }
      } else if answer.offer == nil {
        Text(
          answer.pages.isEmpty
            ? "It is switched off. Switched on, a model reads your mail at night and keeps a page on each person and company you write to."
            : "It is switched off. What is here stays, and nothing new is written."
        )
        .font(Letters.message).foregroundStyle(Tint.ink)
        Pill("Look and switch it on", .pale, size: .small, id: "wiki.on") {
          act(.keep(WikiWords.first))
        }
        .padding(.top, Space.xs)
      }
      if let offer = answer.offer { offered(offer) }
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page)
    .accessibilityElement(children: .contain).accessibilityIdentifier("wiki.state")
  }

  private func offered(_ offer: WikiOffer) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(verbatim: offer.title).font(Letters.message.semibold).foregroundStyle(Tint.ink)
      Text(verbatim: offer.why).font(Letters.second).foregroundStyle(Tint.text2)
      Abreast(alignment: .center, spacing: Space.m) {
        Pill("Look and sign", size: .small, id: "wiki.offer.yes") { act(.keep(offer.kinds)) }
        WordButton("No, thanks", id: "wiki.offer.no") { act(.decline(offer)) }
      }
      .padding(.top, Space.xs)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.card).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("wiki.offer")
  }
}

/// The pages by what they are about, and below them what the owner added and put on none yet.
struct WikiRows: View {
  let answer: WikiAnswer
  let isSearch: Bool
  let now: Date
  let page: (WikiPageId) -> Void
  let source: (WikiSourceId) -> Void

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      if answer.pages.isEmpty { nothing }
      group("People", [.person])
      group("Companies", [.company])
      group("Projects", [.project])
      if !isSearch, !answer.unplaced.isEmpty {
        GroupLabel("Not on a page yet")
        ForEach(answer.unplaced, id: \.id) { row in
          WikiSourceLine(row: row, now: now) { source(row.id) }
        }
      }
    }
  }

  @ViewBuilder private var nothing: some View {
    if isSearch {
      Text("No page has this name").font(Letters.second).foregroundStyle(Tint.text2)
        .frame(maxWidth: .infinity).padding(.top, Space.xl)
        .accessibilityIdentifier("wiki.nothing")
    } else if answer.on {
      Text("No page yet. One begins by itself for whoever you write to on two different days.")
        .font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, Space.page)
        .accessibilityIdentifier("wiki.none")
    }
  }

  @ViewBuilder private func group(_ title: LocalizedStringKey, _ kinds: [WikiPageKind]) -> some View
  {
    let rows = answer.pages.filter { kinds.contains($0.kind) }
    if !rows.isEmpty {
      GroupLabel(title)
      ForEach(rows, id: \.id) { row in WikiPageLine(row: row, now: now) { page(row.id) } }
    }
  }
}

struct WikiPageLine: View {
  let row: WikiRow
  let now: Date
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      ListRow(
        Text(MarkedText.attributed(row.title)).exactly(),
        line: Text(verbatim: WikiWords.line(row, now: now)), isBeside: true
      ) {
        EmptyView()
      } end: {
        Image(systemName: "chevron.right").font(Letters.chevron).accessibilityHidden(true)
      }
      .multilineTextAlignment(.leading)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine).accessibilityIdentifier("wiki.page.\(row.id)")
  }
}

struct WikiSourceLine: View {
  let row: WikiSourceRow
  let now: Date
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      ListRow(
        Text(MarkedText.attributed(WikiWords.origin(row.kind, title: row.title, by: row.by)))
          .exactly(),
        line: Text(
          verbatim: row.opens
            ? Words.when(Date(millis: row.at), now: now)
            : "\(Words.when(Date(millis: row.at), now: now)). It is no longer there."),
        isBeside: true
      ) {
        EmptyView()
      } end: {
        Image(systemName: "chevron.right").font(Letters.chevron).accessibilityHidden(true)
      }
      .multilineTextAlignment(.leading)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine).accessibilityIdentifier("wiki.source.\(row.id)")
  }
}
