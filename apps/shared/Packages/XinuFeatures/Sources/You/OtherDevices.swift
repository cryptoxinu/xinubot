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
  @State private var answer = Reading<DevicesAnswer>()
  @State private var removal: DeviceRemoval?

  /// Of one that came in lately its own card asks.
  private var others: [DeviceRecord] {
    let new = Set(workspace.newDevices.map(\.id))
    return (answer.value?.devices ?? []).filter {
      $0.state == .enrolled && $0.id != workspace.deviceId && !new.contains($0.id)
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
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
    .rereads(workspace, stage, on: workspace.news.devices) {
      await answer.read("/devices", of: workspace)
    }
    .sheet(item: $removal) { removal in
      RemoveDevicePage(model: removal, roster: roster) { self.removal = nil }.sheetLook()
    }
  }

  private func line(_ device: DeviceRecord) -> String {
    let rights = device.canApprove ? "Can approve" : "Cannot approve"
    guard let seen = device.lastSeenAt else { return rights }
    return "\(rights). Last here \(Words.at(Date(millis: seen), now: workspace.now()))"
  }

  private static func symbol(_ kind: DeviceKind) -> String {
    switch kind {
    case .phone: "iphone"
    case .cli: "terminal"
    default: "display"
    }
  }
}

/// Asks why a device goes, and says what it leaves at work.
struct RemoveDevicePage: View {
  let model: DeviceRemoval
  let roster: RosterModel
  let close: () -> Void

  var body: some View {
    Steps {
      RemoveDeviceContent(model: model) { roster.entry($0)?.face }
    } buttons: {
      if model.step == .leftWork {
        Pill("Stop what it began", .danger, size: .large, id: "remove.stop") { act() }
          .disabled(model.isBusy)
        WordButton("Leave it going", .ink, id: "remove.leave") { model.leaveWork() }
          .frame(minHeight: Size.touch).disabled(model.isBusy)
      } else {
        Pill("Remove it", .danger, size: .large, id: "remove.do") { act() }
          .disabled(!model.canRemove)
        WordButton("Not now", .ink, id: "remove.cancel", action: close)
          .frame(minHeight: Size.touch).disabled(model.isBusy)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("remove")
    .interactiveDismissDisabled(model.isBusy)
    .task { await model.load() }
    .onChange(of: model.step) { if model.step == .isOver { close() } }
  }

  private func act() { Task { await model.remove() } }
}

struct RemoveDeviceContent: View {
  let model: DeviceRemoval
  let face: (Slug) -> BotFace?
  /// More of them would push the question off the page.
  private static let most = 4

  var body: some View {
    Hero(
      .app, state: .needs,
      title: Text(
        MarkedText.attributed(
          model.step == .asks ? "Remove “\(model.device.name)”?" : "“\(model.device.name)” is out")),
      line: Text(
        model.step == .asks
          ? "It can no longer read, write or approve anything. To use it again you pair it anew."
          : "Only what it began is still there."))
    if model.step == .asks {
      card {
        AnswerRow(
          Text("I lost it, or somebody has it"), isPicked: model.why == .lost, id: "remove.lost"
        ) { model.say(.lost) }
        AnswerRow(
          Text("I do not use it any more"), isPicked: model.why == .unused, id: "remove.unused"
        ) { model.say(.unused) }
      }
    }
    if model.work?.isEmpty != true { left }
    if let problem = model.problem {
      NoteLine(
        symbol: "exclamationmark.triangle", text: Text(verbatim: problem), tint: Tint.danger
      )
      .accessibilityIdentifier("remove.problem")
    }
  }

  private var left: some View {
    card {
      CardHead(
        Text(model.work == nil ? "What it began" : "It began this"),
        line: Text(
          "It goes on, but asks you from now on. Full access and “run everything” no longer count for it."
        ))
      if let work = model.work {
        ForEach(Array(work.prefix(Self.most).enumerated()), id: \.offset) { _, one in row(one) }
        if work.count > Self.most {
          Text("And \(work.count - Self.most) more").font(Letters.second)
            .foregroundStyle(Tint.text2).padding(.top, Space.s)
        }
      }
      if model.step == .asks, model.why != nil {
        AnswerRow(
          Text("Also stop what it began"), isPicked: model.stopsWork, id: "remove.stops"
        ) { model.toggleWork() }
      }
    }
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
