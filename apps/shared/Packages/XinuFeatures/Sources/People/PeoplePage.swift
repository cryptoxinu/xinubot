import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// Everybody whom the bots know in one space, and below them the organisations and places. A tap opens a person.
struct PeoplePage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: PeopleModel
  @FocusState private var isTyping: Bool

  init(
    workspace: Workspace, roster: RosterModel, stage: Stage, space: Slug,
    go: @escaping (Place) -> Void
  ) {
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    self.go = go
    _model = State(initialValue: PeopleModel(workspace, space: space))
  }

  var body: some View {
    SidePage("People", id: "people") {
      VStack(alignment: .leading, spacing: Space.l) {
        Sentence {
          Text("Whom your bots know in")
          InlinePill(Words.space(model.asked.space), id: "people.space") {
            ForEach(roster.spaces(of: nil), id: \.self) { space in
              Button(Words.space(space)) { model.asked.space = space }
            }
          }
        }
        .font(Letters.lead).foregroundStyle(Tint.ink)
        .padding(.horizontal, Space.page)
        PeopleFound(
          model: model, isLive: workspace.link.isLive, isTyping: $isTyping, id: "people"
        ) { go(.person($0.entityId, in: model.asked.space)) }
      }
      .padding(.top, Space.l)
    }
    .task(id: model.asked.space) { await model.showCopy() }
    .rereads(workspace, stage, on: workspace.readings()) { await model.read() }
    .onChange(of: workspace.purges) { model.letGo() }
  }
}

/// The field to search in and who was found: on the page of all, and where the owner says who somebody else is.
struct PeopleFound: View {
  @Bindable var model: PeopleModel
  let isLive: Bool
  let isTyping: FocusState<Bool>.Binding
  let id: String
  /// Whom the owner is looking at already.
  var without: EntityId?
  let pick: (KnownPerson) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      SearchField(
        text: $model.asked.words, isTyping: isTyping, in: .page, id: "\(id).search",
        label: without == nil ? "Search people, organisations and places" : "Search people"
      )
      .padding(.horizontal, Space.page)
      if !isLive { OfflinePeople(isKnown: model.isKnown) }
      if model.isKnown, people.isEmpty, others.isEmpty {
        nothing
      } else if model.isKnown {
        VStack(alignment: .leading, spacing: 0) {
          PeopleRows(people: people, pick: pick)
          OtherRows(others: others)
        }
      } else if let problem = model.problem, isLive {
        VStack(alignment: .leading, spacing: Space.s) {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
          QuietAction(.tryNow, id: "\(id).again") { Task { await model.read() } }
        }
        .padding(.horizontal, Space.page)
      } else if isLive {
        ComingRows("The people your bots know are on their way")
      }
    }
    .task(id: model.asked) {
      // Each letter is a new question. Only the last one is asked.
      try? await Task.sleep(for: Self.pause)
      if !Task.isCancelled, isLive, !model.isAnswered { await model.read() }
    }
  }

  private static let pause: Duration = .milliseconds(250)

  private var people: [KnownPerson] { model.people.filter { $0.entityId != without } }
  /// Nobody is one with an organisation or a place.
  private var others: [KnownOther] { without == nil ? model.others : [] }

  @ViewBuilder private var nothing: some View {
    if model.isSearch || without != nil {
      Text(
        !model.isSearch
          ? "There is nobody else here" : without == nil ? "Nothing matches" : "Nobody matches"
      )
      .font(Letters.second).foregroundStyle(Tint.text2)
      .frame(maxWidth: .infinity).padding(.top, Space.xl)
      .accessibilityIdentifier("\(id).nothing")
    } else {
      Hero(
        .app, title: Text("Nobody yet"),
        line: Text(
          "People come from an address book that you connect, and when you say who somebody is.")
      )
      .padding(.top, Space.l)
    }
  }
}

struct OfflinePeople: View {
  let isKnown: Bool

  var body: some View {
    Text(
      isKnown
        ? "Your Mac cannot be reached. You can change something here when it is back."
        : "Your Mac cannot be reached. Whom your bots know is kept there, and shows up when it is back."
    )
    .font(Letters.second).foregroundStyle(Tint.text2)
    .padding(.horizontal, Space.page)
    .accessibilityIdentifier("people.offline")
  }
}

struct PeopleRows: View {
  let people: [KnownPerson]
  let pick: (KnownPerson) -> Void

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      ForEach(people) { person in
        Button {
          pick(person)
        } label: {
          // A stranger chose the name and the address, so what cannot be seen in them is shown.
          ListRow(
            Text(address: MarkedText.attributed(PersonWords.name(person))),
            line: Text(address: MarkedText.attributed(PersonWords.line(person))), isBeside: true
          ) {
            EmptyView()
          } end: {
            Image(systemName: "chevron.right").font(Letters.chevron).accessibilityHidden(true)
          }
          .multilineTextAlignment(.leading)
        }
        .buttonStyle(RowStyle())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("person.\(person.entityId)")
      }
    }
  }
}

/// Organisations and places. There is nothing to join, to split or to say of their voice, so a tap opens nothing.
struct OtherRows: View {
  let others: [KnownOther]

  var body: some View {
    if !others.isEmpty {
      LazyVStack(alignment: .leading, spacing: 0) {
        GroupLabel("Organisations and places")
        ForEach(others) { other in
          ListRow(
            Text(address: MarkedText.attributed(other.name)),
            line: Text(verbatim: PersonWords.line(other))
          ) {
            EmptyView()
          }
          .multilineTextAlignment(.leading)
          .accessibilityElement(children: .combine)
          .accessibilityIdentifier("other.\(other.entityId)")
        }
      }
    }
  }
}
