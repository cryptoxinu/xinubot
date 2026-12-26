import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuVerify

/// The accounts of the owner that bots may read, and the services that could be added. No service has a screen of its
/// own: all of it is drawn from what the daemon says of it (rules 1 and 2).
enum ConnectionsSurface: Surface {
  nonisolated static let id = "connections"
  /// With `account` it opens that connection, and with `repair` it does at once what the card asks for. With `thing` it
  /// opens the connector that this key of the rules belongs to. With `service` it opens the sheet of that service, and
  /// `space` is the one that it is asked for.
  nonisolated static func repairing(_ account: AccountId) -> [String: String] {
    ["account": account, "repair": "yes"]
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let host = context.stage.host as? any ConnectionsHost {
      let model = ConnectionsModel(host: host)
      if parameters["account"] != nil || parameters["thing"] != nil {
        OpenedConnection(
          flow: ConnectionFlow(
            .detail, id: parameters["account"], model: model, stage: context.stage),
          thing: parameters["thing"], repairs: parameters["repair"] != nil)
      } else if let service = parameters["service"] {
        OfferedService(
          flow: ConnectionFlow(
            .service(service), for: parameters["space"], model: model, stage: context.stage))
      } else {
        ConnectionsPage(model: model, stage: context.stage)
      }
    }
  }
}

struct ConnectionsPage: View {
  @State private var model: ConnectionsModel
  @State private var shown: Shown?
  private let stage: Stage

  init(model: ConnectionsModel, stage: Stage) {
    _model = State(initialValue: model)
    self.stage = stage
  }

  var body: some View {
    SidePage("Connections", id: "connections", isList: true) {
      ConnectionsList(model: model) { open($0, id: $1, repairs: $2) }
        .padding(.top, Space.m)
    } tools: {
      if !Compat.isPhone {
        RoundButton("Refresh", "arrow.clockwise", id: "connections.refresh") {
          Task { await model.refresh() }
        }
      }
    }
    .refreshable { await model.refresh() }
    .task(id: model.host.link.isLive) { await model.follow() }
    .sheet(item: $shown) { ConnectionSheet(flow: $0.flow).sheetLook() }
  }

  private func open(_ page: ConnectionFlow.Page, id: AccountId?, repairs: Bool) {
    let flow = ConnectionFlow(page, id: id, model: model, stage: stage)
    shown = Shown(flow: flow)
    if repairs { Task { await flow.repair() } }
  }
}

/// The sheet stays the same one while its flow gets a connection: another identity would be another sheet, and the one
/// that goes ends the sign-in.
private struct Shown: Identifiable {
  let flow: ConnectionFlow
  var id: ObjectIdentifier { ObjectIdentifier(flow) }
}

/// One connection on its own, opened from its card.
private struct OpenedConnection: View {
  @State var flow: ConnectionFlow
  var thing: String?
  let repairs: Bool

  var body: some View {
    ConnectionSheet(flow: flow)
      .task {
        await flow.model.load()
        if let row = flow.model.row(ruledBy: thing) { flow.show(account: row.id) }
        if repairs || (thing != nil && flow.row?.pendingId != nil) { await flow.repair() }
        await flow.model.follow()
      }
  }
}

struct ConnectionsList: View {
  let model: ConnectionsModel
  let open: (ConnectionFlow.Page, AccountId?, _ repairs: Bool) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let problem = model.problem {
        Banner(Text(verbatim: problem)).padding(.horizontal, Space.page)
          .frame(maxWidth: .infinity)
      }
      if model.answer == nil {
        if model.problem == nil { ComingRows("Loading your connections") }
      } else {
        rows
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .animation(Motion.calm(Motion.settle), value: model.answer)
  }

  @ViewBuilder private var rows: some View {
    if model.connected.isEmpty, model.unfinished.isEmpty {
      let canStart = !model.services.isEmpty
      Hero(
        .app, state: canStart ? .idle : .asleep, size: Size.Avatar.pin,
        title: Text("Nothing connected yet"),
        line: Text(
          canStart
            ? "Pick a service. Your bots can read it then, and ask you before they change anything."
            : "This version of Xinu Bot brings no service to connect.")
      )
      .padding(.vertical, Space.xl)
    }
    if !model.connected.isEmpty {
      GroupLabel("Connected")
      ForEach(model.connected, id: \.id) { ConnectedRow(row: $0, model: model, open: open) }
    }
    if !model.unfinished.isEmpty {
      GroupLabel("Not finished")
      ForEach(model.unfinished, id: \.id) { ConnectedRow(row: $0, model: model, open: open) }
    }
    if !model.services.isEmpty {
      GroupLabel("Add")
      ForEach(model.services, id: \.id) { service in
        Button {
          open(.service(service.id), nil, false)
        } label: {
          ListRow(Text(verbatim: service.name).exactly(), line: line(service)) {
            VaultFace(service: service.name)
          } end: {
            Image(systemName: "plus").font(Letters.tileSymbol).foregroundStyle(Tint.ink)
              .accessibilityHidden(true)
          }
        }
        .buttonStyle(RowStyle())
        .accessibilityHint("Says what it may read")
        .accessibilityIdentifier("service.\(service.id)")
      }
    }
  }

  private func line(_ service: ServiceView) -> Text? {
    let words =
      service.parts.map { ConnectionWords.list($0.map(\.name)) } ?? service.note
      ?? service.can.map { ConnectionWords.things($0.reads) }
    return words.map { Text(verbatim: $0.prefix(1).uppercased() + $0.dropFirst()) }
  }
}

/// One account: whose it is, its service and space, and how it is.
private struct ConnectedRow: View {
  let row: ConnectionView
  let model: ConnectionsModel
  let open: (ConnectionFlow.Page, AccountId?, _ repairs: Bool) -> Void

  var body: some View {
    let look = ListRow(Text(verbatim: row.label).exactly(), line: Text(verbatim: line).exactly()) {
      VaultFace(service: model.name(row))
    } end: {
      end
    }
    Group {
      if let title = act {
        look.contentShape(.rect).onTapGesture { open(.detail, row.id, false) }
          .accessibilityElement(children: .contain)
          .accessibilityAction(named: Text("Open")) { open(.detail, row.id, false) }
          .accessibilityAction(named: Text(title)) { open(.detail, row.id, true) }
      } else {
        Button {
          open(.detail, row.id, false)
        } label: {
          look
        }
        .buttonStyle(RowStyle()).accessibilityElement(children: .combine)
      }
    }
    .accessibilityIdentifier("connection.\(row.id)")
  }

  private var line: String {
    // Before anybody signed in, a row has the name of its service.
    let name = model.name(row)
    let space = Words.space(row.space)
    let place = row.label == name ? space : "\(name) · \(space)"
    return row.step.map { "\(place) · step \($0.n) of \($0.of)" } ?? place
  }

  /// What the owner has to do, when they have to.
  private var act: LocalizedStringResource? {
    switch row.words {
    case .needsYou: ConnectionWords.repair(row.reason)
    case .notFinished:
      ConnectionWords.ofServers.contains(row.reason ?? "")
        ? ConnectionWords.repair(row.reason) : "Continue"
    case .working where row.pendingId != nil: "Look"
    case .working where row.ends(within: 3, of: model.host.now()) != nil: "Sign in"
    default: nil
    }
  }

  @ViewBuilder private var end: some View {
    if let act {
      Pill(row.words == .needsYou ? .main : .pale, size: .small, id: "repair.\(row.id)") {
        open(.detail, row.id, true)
      } words: {
        Text(act)
      }
    } else {
      switch row.words {
      case .paused: Text("Paused")
      case .removing: Text("Removing")
      case _ where row.reason == "catching_up": Text("Catching up")
      default:
        if let last = row.lastSync {
          Text(verbatim: Words.when(Date(millis: last), now: model.host.now()))
            .accessibilityLabel(
              "Last looked at \(Words.moment(Date(millis: last), now: model.host.now()))")
        } else {
          Text("Works")
        }
      }
    }
  }
}
