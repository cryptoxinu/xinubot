import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// The other devices of the owner. A tap on one leads to its removal, as when a phone is lost.
struct OtherDevices: View {
  let workspace: Workspace
  let stage: Stage
  let roster: RosterModel
  /// They have rows and pages of their own.
  var helpers: Set<DeviceId> = []
  @State private var answer = Reading<DevicesAnswer>()
  @State private var removal: DeviceRemoval?

  /// Of one that came in lately its own card asks.
  private var others: [DeviceRecord] {
    let new = Set(workspace.newDevices.map(\.id))
    return (answer.value?.devices ?? []).filter {
      $0.state == .enrolled && $0.id != workspace.deviceId && !new.contains($0.id)
        && !helpers.contains($0.id)
    }
  }

  /// Why devices may be missing here. A list that nobody could read is not an empty one.
  static func trouble(_ answer: Reading<DevicesAnswer>, link: LinkState) -> String? {
    if let problem = answer.problem { return "Your other devices could not be read. \(problem)" }
    guard answer.value == nil, !link.isLive, link != .connecting else { return nil }
    return "Your other devices are shown here once your Mac can be reached."
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let trouble = Self.trouble(answer, link: workspace.link) { note(trouble) }
      if !others.isEmpty {
        GroupLabel("Your other devices")
        ForEach(others, id: \.id) { device in
          Button {
            removal = DeviceRemoval(device, workspace: workspace)
          } label: {
            ListRow(
              Text(MarkedText.attributed(device.name)), line: Text(verbatim: line(device))
            ) {
              Tile(Self.symbol(device.kind))
            } end: {
              Text("Remove")
            }
          }
          .buttonStyle(RowStyle()).accessibilityIdentifier("device.other")
        }
      }
    }
    .rereads(workspace, stage, on: workspace.news.devices) { await read() }
    .asksToRemoveDevice($removal) { roster.entry($0)?.face }
  }

  private func read() async { await answer.read("/devices", of: workspace) }

  private func note(_ trouble: String) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      NoteLine(
        symbol: "exclamationmark.triangle", text: Text(verbatim: trouble), tint: Tint.danger
      )
      .accessibilityIdentifier("devices.problem")
      if workspace.link.isLive {
        WordButton("Look again", .ink, id: "devices.again") { Task { await read() } }
          .frame(minHeight: Size.touch)
      }
    }
    .padding(.horizontal, Space.l)
  }

  private func line(_ device: DeviceRecord) -> String {
    let rights =
      device.kind == .node ? "Only helps" : device.canApprove ? "Can approve" : "Cannot approve"
    guard let seen = device.lastSeenAt else { return rights }
    return "\(rights). Last here \(Words.at(Date(millis: seen), now: workspace.now()))"
  }

  static func symbol(_ kind: DeviceKind) -> String {
    switch kind {
    case .phone: "iphone"
    case .cli: "terminal"
    default: "display"
    }
  }
}

extension View {
  /// Call `gone` only after removal succeeds.
  func asksToRemoveDevice(
    _ selection: Binding<DeviceRemoval?>, gone: (() -> Void)? = nil,
    face: @escaping (Slug) -> BotFace?
  ) -> some View {
    self.sheet(item: selection) { removal in
      RemoveDevicePage(model: removal, face: face) {
        selection.wrappedValue = nil
        if removal.isOver { gone?() }
      }.sheetLook()
    }
  }
}

/// Asks why a device goes, and says what it leaves at work.
struct RemoveDevicePage: View {
  let model: DeviceRemoval
  let face: (Slug) -> BotFace?
  let close: () -> Void

  var body: some View {
    Steps {
      RemoveDeviceContent(model: model, face: face)
    } buttons: {
      Pill("Remove", .danger, size: .large, id: "remove.do") {
        Task { await model.remove() }
      }
      .disabled(!model.canRemove)
      WordButton("Cancel", .ink, id: "remove.cancel", action: close)
        .frame(minHeight: Size.touch).disabled(model.isBusy)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("remove")
    .interactiveDismissDisabled(model.isBusy)
    .task { await model.load() }
    .onChange(of: model.isOver) { if model.isOver { close() } }
  }
}

struct RemoveDeviceContent: View {
  let model: DeviceRemoval
  let face: (Slug) -> BotFace?
  /// More of them would push the question off the page.
  private static let most = 4

  var body: some View {
    Hero(
      .app, state: .needs,
      title: Text(MarkedText.attributed("Remove “\(model.device.name)”?")),
      line: Text(
        model.isHelper
          ? "Everything that it was allowed to do ends now, and the house it stands in leaves Rooms with all its things. To use it again you pair it anew."
          : "It can no longer read, write or approve anything. To use it again you pair it anew."))
    if !model.isHelper { questions }
    if let problem = model.problem {
      NoteLine(
        symbol: "exclamationmark.triangle", text: Text(verbatim: problem), tint: Tint.danger
      )
      .accessibilityIdentifier("remove.problem")
    }
  }

  @ViewBuilder private var questions: some View {
    card {
      AnswerRow(
        Text("I lost it, or somebody has it"), isPicked: model.why == .lost, id: "remove.lost"
      ) { model.say(.lost) }
      AnswerRow(
        Text("I do not use it any more"), isPicked: model.why == .unused, id: "remove.unused"
      ) { model.say(.unused) }
    }
    .disabled(model.isBusy)
    left.disabled(model.isBusy)
    if let count = model.onlyThere, count > 0 { hidden(count) }
    if model.isNotCounted { notCounted }
  }

  private var left: some View {
    card {
      if model.work?.isEmpty == true {
        CardHead(
          Text("Nothing that it began is at work"),
          line: Text(
            model.asksOfWork
              ? "Until it is out, it can still begin something. \(model.fate ?? "")"
              : "Until it is out, it can still begin something."))
      } else {
        CardHead(
          Text(model.work == nil ? "What it began" : "It began this"),
          line: model.fate.map { Text(verbatim: $0) })
      }
      if let work = model.work {
        ForEach(Array(work.prefix(Self.most).enumerated()), id: \.offset) { _, one in row(one) }
        if work.count > Self.most {
          Text("And \(work.count - Self.most) more").font(Letters.second)
            .foregroundStyle(Tint.text2).padding(.top, Space.s)
        }
      }
      if model.asksOfWork {
        AnswerRow(
          Text("Also stop what it began"), isPicked: model.stopsWork, id: "remove.stops"
        ) { model.toggleWork() }
      }
    }
  }

  /// Said before it goes: afterwards nobody could know what is missing.
  private func hidden(_ count: Int) -> some View {
    card {
      CardHead(
        Text(verbatim: VaultWords.onlyThere(count)),
        line: Text(verbatim: VaultWords.afterRemoval(count)))
    }
    .accessibilityElement(children: .combine).accessibilityIdentifier("remove.vault")
  }

  /// It may go all the same: a lost device does not wait for a number.
  private var notCounted: some View {
    card {
      CardHead(
        Text("What only it can see"),
        line: Text(verbatim: VaultWords.notCounted(on: "that device")))
      WordButton("Look again", .ink, id: "remove.vault.again") { Task { await model.load() } }
        .frame(minHeight: Size.touch)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("remove.vault.unknown")
  }

  private func row(_ one: DeviceWork) -> some View {
    let bot = face(one.bot) ?? .app
    return HStack(alignment: .center, spacing: Space.m) {
      Avatar(bot, size: Size.Avatar.list)
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: bot.name).font(Letters.message.medium).foregroundStyle(Tint.ink)
        name(one).font(Letters.second).foregroundStyle(Tint.text2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.top, Space.m)
    .accessibilityElement(children: .combine).accessibilityIdentifier("remove.work")
  }

  private func name(_ one: DeviceWork) -> Text {
    guard let title = one.title else { return Text("In a talk that only that device can read") }
    return title.isEmpty ? Text("No title") : Text(MarkedText.attributed(title))
  }

  private func card(@ViewBuilder _ content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 0) { content() }
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(Space.l).ground(.card)
  }
}
