import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The further Macs of the owner that help (R-683). Each has a page that says what it may do.
struct HelperRows: View {
  let macs: [NodeView]
  let open: (DeviceId) -> Void

  var body: some View {
    if !macs.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        GroupLabel("Macs that help")
        ForEach(macs, id: \.id) { mac in
          Button {
            open(mac.id)
          } label: {
            ListRow(
              Text(MarkedText.attributed(mac.name)), line: Text(verbatim: mac.line), isBeside: true
            ) {
              Tile("laptopcomputer")
            } end: {
              Image(systemName: "chevron.right").font(Letters.chevron).accessibilityHidden(true)
            }
          }
          .buttonStyle(RowStyle()).accessibilityIdentifier("device.helper")
        }
      }
    }
  }
}

/// What the owner can lend of a Mac that helps, each with a yes of its own (R-730). The names are those of the rules.
enum Lending: String, CaseIterable {
  case desk, shell

  func isIn(_ some: NodeLending?) -> Bool {
    switch self {
    case .desk: some?.desk == true
    case .shell: some?.shell == true
    }
  }
  var title: String {
    switch self {
    case .desk: "Its programs and its screen"
    case .shell: "Commands in a folder"
    }
  }
  /// What the owner reads before the sheet, which says it whole.
  var line: String {
    switch self {
    case .desk:
      "When you ask for it, a bot sees and uses one program there, or the whole screen. Whoever touches that Mac stops it at once."
    case .shell:
      "When you ask for it, a bot runs commands there in the one folder that you name. It reaches nothing else and no network."
    }
  }
}

/// One Mac that helps, and the one place where the owner chooses what it may do. Until then it may do nothing.
@MainActor @Observable
final class HelperModel {
  let id: DeviceId
  /// What the owner calls the house that it stands in.
  var name = ""
  private(set) var mac: NodeView?
  /// The server knows it no more.
  private(set) var isGone = false
  private(set) var isBusy = false
  private(set) var problem: String?
  private(set) var removal: DeviceRemoval?
  private let workspace: Workspace
  private let stage: Stage

  init(_ id: DeviceId, workspace: Workspace, stage: Stage) {
    (self.id, self.workspace, self.stage) = (id, workspace, stage)
  }

  /// It stands in a network that the owner has not said yes to, so there is something to choose.
  var asksForHouse: Bool {
    mac?.here != nil && mac?.canHouse == true && mac?.house?.isThere != true
  }

  /// What it can be lent for: what is turned on at that Mac, and what the owner has said yes to already, which they can
  /// take back from here also when it is off there. Empty in a version that lends nothing.
  var lendings: [Lending] {
    guard let may = mac?.mayLend else { return [] }
    return Lending.allCases.filter { $0.isIn(may) || $0.isIn(mac?.canLend) }
  }
  func mayLend(_ what: Lending) -> Bool { what.isIn(mac?.mayLend) }
  func isOffThere(_ what: Lending) -> Bool { mac?.online == true && !what.isIn(mac?.canLend) }

  /// Nil: it cannot be called this.
  var house: String? {
    let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
    // The server counts as JavaScript does.
    return name.isEmpty || name.utf16.count > Self.longest ? nil : name
  }
  var isTooLong: Bool {
    name.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > Self.longest
  }
  static let longest = 40

  func read() async {
    do {
      let answer: NodesAnswer = try await workspace.load("/nodes")
      mac = answer.nodes.first { $0.id == id }
      isGone = mac == nil
      if name.isEmpty, let house = mac?.house { name = house.name }
      if mac != nil, problem == Self.unread { problem = nil }
    } catch is CancellationError {} catch { if mac == nil { problem = Self.unread } }
  }
  private static let unread = "It could not be read how this Mac is."

  /// Reads again while its page is open: nobody tells the app that a Mac came or went.
  func follow() async {
    while !Task.isCancelled {
      guard (try? await Task.sleep(for: .seconds(5))) != nil else { return }
      if workspace.link.isLive, stage.signing == nil, !isBusy { await read() }
    }
  }

  /// Shows the sheet with what the server has written down. Nothing holds before it is signed.
  func allow() async {
    guard let house, let here = mac?.here else { return }
    await change("house", ["v": .integer(1), "name": .string(house), "mark": .string(here)])
  }

  /// Holds at once and needs no face.
  func takeBack() async { await change("house", nil) }

  func lend(_ what: Lending) async { await change(what.rawValue, ["v": .integer(1)]) }
  func takeBack(_ what: Lending) async { await change(what.rawValue, nil) }

  /// The work in that Mac ends at once. It needs no face either.
  func endWork() async {
    guard !isBusy else { return }
    isBusy = true
    problem = nil
    do {
      try await workspace.now(Mutation(kind: .other, route: "POST /nodes/\(id)/end"))
    } catch { problem = Self.words(error) }
    isBusy = false
    await read()
  }

  /// To where the owner sees that Mac, and takes it.
  func look(at computer: ComputerId) async {
    await stage.perform(
      .open(surface: ComputerSurface.id, ComputerSurface.parameters(computer)), card: nil)
  }

  private func change(_ what: String, _ value: JSONObject?) async {
    guard !isBusy else { return }
    isBusy = true
    problem = nil
    do {
      let answer = try await workspace.stage([
        .object([
          "kind": .string("thing_setting"), "key": .string("node:\(id):ns:\(what)"),
          "value": value.map(JSONValue.object) ?? .null,
        ])
      ])
      if answer.inForce != true {
        await stage.perform(.sign(.owner(OwnerAsk.policy(answer))), card: nil)
      }
    } catch { problem = Self.words(error) }
    isBusy = false
    await read()
  }

  func asksToRemove() async {
    problem = nil
    do {
      let answer: DevicesAnswer = try await workspace.load("/devices")
      guard let device = answer.devices.first(where: { $0.id == id }) else {
        isGone = true
        return
      }
      removal = DeviceRemoval(device, workspace: workspace)
    } catch { problem = Words.problem(error) }
  }
  func asked() { removal = nil }

  static func words(_ error: any Error) -> String {
    guard let body = (error as? DaemonError)?.body else { return Words.problem(error) }
    if body.code == .nodeOffline { return "That Mac is not connected now. Open Xinu Host there." }
    guard case .string(let reason)? = body.details?["reason"] else { return Words.problem(error) }
    return switch reason {
    case "same_house":
      "That Mac is in the same house as your bots’ Mac, which reaches everything there itself."
    case "has_mac": "Another Mac of yours helps in that house already."
    case "name_taken": "Another house has this name already."
    case "moved": "That Mac is in another network by now. Look again."
    case "other_house":
      if case .string(let name)? = body.details?["name"] {
        "The things of “\(name)” are still in Rooms. Remove them there first, or give this house the same name if it is the same one."
      } else {
        Words.problem(error)
      }
    default: Words.problem(error)
    }
  }
}

struct HelperPage: View {
  let workspace: Workspace
  let stage: Stage
  let roster: RosterModel
  let close: () -> Void
  @State private var model: HelperModel

  init(
    _ id: DeviceId, workspace: Workspace, stage: Stage, roster: RosterModel,
    close: @escaping () -> Void
  ) {
    self.workspace = workspace
    self.stage = stage
    self.roster = roster
    self.close = close
    _model = State(initialValue: HelperModel(id, workspace: workspace, stage: stage))
  }

  var body: some View {
    SidePage("Mac that helps", id: "helper") {
      HelperContent(model: model)
    } buttons: {
      if model.mac != nil {
        WordButton("Remove this Mac", .danger, id: "helper.remove") {
          Task { await model.asksToRemove() }
        }
        .frame(minHeight: Size.touch).disabled(!workspace.link.isLive)
      }
    }
    .rereads(workspace, stage, on: workspace.news.devices) { await model.read() }
    .task { await model.follow() }
    .asksToRemoveDevice(removal, gone: close) { roster.entry($0)?.face }
  }

  private var removal: Binding<DeviceRemoval?> {
    Binding(get: { model.removal }, set: { if $0 == nil { model.asked() } })
  }
}

/// The page without its bars.
struct HelperContent: View {
  @Bindable var model: HelperModel

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      if let mac = model.mac {
        Hero(
          .app, state: mac.online ? (mac.house?.isThere == true ? .done : .idle) : .asleep,
          title: Text(MarkedText.attributed(mac.name)), line: Text(verbatim: mac.line)
        )
        .accessibilityElement(children: .combine).accessibilityIdentifier("helper.head")
        if let lent = mac.lent { work(lent) }
        if let house = mac.house { allowed(house) }
        if model.asksForHouse { asks(mac) }
        ForEach(model.lendings, id: \.self) { lending($0) }
        if let problem = model.problem {
          NoteLine(
            symbol: "exclamationmark.triangle", text: Text(verbatim: problem), tint: Tint.danger
          )
          .accessibilityIdentifier("helper.problem")
        }
        Text(verbatim: rest)
          .font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      } else {
        Hero(
          .app, state: .waiting,
          title: Text(
            model.isGone ? "This Mac is removed" : model.problem == nil ? "One moment" : "No answer"
          ),
          line: model.problem.map { Text(verbatim: $0) })
      }
    }
    .padding(.horizontal, Space.page)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// What stays true of it, whatever the owner has said yes to.
  private var rest: String {
    let never = "It may do nothing else. It never signs or approves for you"
    if model.mayLend(.desk) {
      return "\(never), and its screen is seen only while a bot works there for you."
    }
    return model.mayLend(.shell)
      ? "\(never), and nobody sees its screen through Xinu Bot."
      : "\(never), and nobody sees its screen or its files through Xinu Bot."
  }

  private func work(_ lent: NodeLentNow) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      CardHead(
        Text(
          verbatim: lent.held
            ? "\(lent.bot) stands still, as somebody is at that Mac" : "\(lent.bot) works there now"
        ),
        line: Text(verbatim: "With \(lent.what), for: \(lent.work)"))
      if let computer = lent.computer {
        Pill("See it", id: "helper.see") { Task { await model.look(at: computer) } }
      }
      WordButton("End", .danger, id: "helper.end") { Task { await model.endWork() } }
        .frame(minHeight: Size.touch).disabled(model.isBusy)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("helper.work")
  }

  private func lending(_ what: Lending) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      CardHead(
        Text(verbatim: what.title),
        line: Text(
          verbatim: model.isOffThere(what)
            ? "You have allowed it here. On that Mac it is turned off, in Xinu Host." : what.line))
      if model.mayLend(what) {
        WordButton("Take this back", .ink, id: "helper.take_back.\(what.rawValue)") {
          Task { await model.takeBack(what) }
        }
        .frame(minHeight: Size.touch).disabled(model.isBusy)
      } else {
        Pill("Allow it", id: "helper.lend.\(what.rawValue)") { Task { await model.lend(what) } }
          .disabled(model.isBusy)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("helper.lending.\(what.rawValue)")
  }

  private func allowed(_ house: NodeHouse) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      CardHead(
        Text(verbatim: "The things of “\(house.name)”"),
        line: Text(
          verbatim: "You, your bots and your routines use them through this Mac. \(count(house))"))
      WordButton("Take this back", .ink, id: "helper.take_back") {
        Task { await model.takeBack() }
      }
      .frame(minHeight: Size.touch).disabled(model.isBusy)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("helper.house")
  }

  private func count(_ house: NodeHouse) -> String {
    switch house.devices {
    case 0: "None is added yet. Add them in Rooms."
    case 1: "1 device is added."
    default: "\(house.devices) devices are added."
    }
  }

  private func asks(_ mac: NodeView) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      CardHead(
        Text(mac.house == nil ? "Let it be there for a house" : "It is in another network now"),
        line: Text(
          mac.house == nil
            ? "It finds the lamps, locks and other things in the house where it is now, and your bots can use them. What is that house called?"
            : "Is it the same house with a new network? Then allow it once more under the same name."
        ))
      TextField("Lake house", text: $model.name).entryLook()
        .accessibilityLabel("The name of that house").accessibilityIdentifier("helper.name")
        .onSubmit { allow() }
      if model.isTooLong {
        Text("That is too long for a name.").font(Letters.second).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("helper.too_long")
      }
      Pill("Allow it", size: .large, id: "helper.allow", action: allow)
        .disabled(model.house == nil || model.isBusy)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("helper.ask")
  }

  private func allow() { Task { await model.allow() } }
}
