import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What is left until the bots can work: one thing at a time, with one button.
struct SetUpPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void

  private var model: SetUpModel { roster.setUp }
  private var face: BotFace { roster.pinned.first?.face ?? .app }

  var body: some View {
    SidePage("Set up", id: "setup") {
      VStack(spacing: Space.xl) {
        Hero(face, state: model.next == nil ? .done : .needs, title: Text(title), line: Text(line))
        VStack(alignment: .leading, spacing: Space.l) {
          ForEach(Array(model.rows.enumerated()), id: \.offset) { _, row in
            if row.name == model.next?.name {
              NextStep(row: row, unconfirmed: model.unconfirmed, host: workspace.hostedBy)
            } else {
              other(row)
            }
          }
        }
        .padding(.horizontal, Space.l)
        .accessibilityElement(children: .contain)
        // It asks nothing of who is setting up, and goes away with either answer.
        if workspace.noticePermission == .notAsked {
          NoticesCard(workspace: workspace, stage: stage)
        }
        if let link = LinkWords(workspace) {
          Text(link.title).font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
      .padding(.top, Space.l)
    } buttons: {
      if let next = model.next {
        Pill(size: .large, id: "setup.next") {
          act(next.name)
        } words: {
          Text(Self.act(next.name, model.unconfirmed))
        }
        .disabled(!workspace.link.isLive)
      }
    }
    .rereads(workspace, stage, on: workspace.news.health) { await model.read(from: workspace) }
  }

  private var title: LocalizedStringKey {
    if model.rows.isEmpty { return "One moment" }
    return model.isUnfinished ? "Let’s get your bots to work" : "Your bots are ready"
  }

  private var line: LocalizedStringKey {
    if model.rows.isEmpty {
      return workspace.hostedBy == nil
        ? "Your Mac says what is left to do." : "Your bot says what is left to do."
    }
    guard model.isUnfinished else {
      return model.next == nil ? "Nothing is left to do." : "There is more they could do."
    }
    return model.left == 1
      ? "One thing is left." : "\(model.left) things are left. It takes a few minutes."
  }

  /// Done, or not possible yet. Only its name and a mark.
  private func other(_ row: SetupRow) -> some View {
    let words = SetUpWords(row, host: workspace.hostedBy)
    let note = row.state == .done ? nil : row.reason ?? "Comes later"
    return StepRow(
      Text(verbatim: words.title), row.state == .done ? .done : .toCome,
      note: note.map { Text(verbatim: $0) }, bot: face
    )
    .padding(.horizontal, Space.l)
    .accessibilityIdentifier("setup.\(row.name.rawValue)")
  }

  private static func act(_ name: SetupRow.Name, _ unconfirmed: ModelSignIn?)
    -> LocalizedStringKey
  {
    switch name {
    case .limits: "Choose the amounts"
    case .modelKey where unconfirmed != nil: "Open the sign-in"
    case .modelKey: "Open the sign-ins"
    case .ask: "Ask something"
    case .access: "Choose"
    case .secondDevice: "Add a device"
    case .hostReady: "See what it needs"
    case .recovery: "Make the key"
    default: "Look again"
    }
  }

  private func act(_ name: SetupRow.Name) {
    switch name {
    case .limits: go(.limits)
    case .modelKey:
      guard let signIn = model.unconfirmed else { return go(.surface(SignInsSurface.list)) }
      let route = SignInsSurface.route(to: signIn.id)
      Task { await stage.perform(.open(surface: route.surface, route.parameters), card: nil) }
    case .ask: ask()
    case .access: go(.access(nil))
    case .secondDevice: go(.device)
    case .hostReady: go(.surface(HostSurface.page))
    case .recovery:
      Task { await stage.perform(.open(surface: RecoverySurface.id, [:]), card: nil) }
    default: Task { await model.read(from: workspace) }
    }
  }

  private func ask() {
    guard let entry = (roster.pinned + roster.others).first else { return go(.inbox) }
    Task {
      do { if let thread = try await roster.talk(with: entry) { go(.thread(thread)) } } catch {
        stage.problem = Words.problem(error)
      }
    }
  }
}

/// The one row that can be done now, as a card.
private struct NextStep: View {
  let row: SetupRow
  let unconfirmed: ModelSignIn?
  let host: String?

  var body: some View {
    let words = SetUpWords(row, host: host)
    TileRow(words.symbol, title: Text(verbatim: words.title), line: line)
      .padding(Space.l).ground(.card)
      .accessibilityIdentifier("setup.\(row.name.rawValue)")
  }

  private var line: Text? {
    if row.name == .modelKey, let unconfirmed { return Text(address: SetUpModel.ask(unconfirmed)) }
    return row.reason.map { Text(verbatim: $0) }
  }
}
