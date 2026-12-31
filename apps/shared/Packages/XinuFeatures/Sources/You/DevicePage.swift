import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What this device may do, and how it ends.
struct DevicePage: View {
  let workspace: Workspace
  let stage: Stage
  let roster: RosterModel
  let go: (Place) -> Void
  /// The Macs that help. Nil until the server has said it.
  @State private var macs = Reading<NodesAnswer>()
  @Environment(Client.self) private var client: Client?
  @Environment(\.macOptions) private var macOptions
  @Environment(\.workJournal) private var workJournal
  @AppStorage(ShowTime.key) private var seconds = VaultDesk.usualTime

  var body: some View {
    SidePage("This \(Compat.deviceWord)", id: "device") {
      VStack(spacing: Space.ten) {
        ForEach(workspace.newDevices, id: \.id) {
          NewDeviceCard(device: $0, workspace: workspace, stage: stage)
        }
        Hero(
          .app, state: workspace.canApprove ? .idle : .waiting,
          title: Text(workspace.approving.title), line: Text(workspace.approving.line))
        NoticesCard(workspace: workspace, stage: stage)
        AlarmsCard(workspace: workspace, stage: stage)
        if let macOptions { MacOptionsCard(options: macOptions) }
        if macOptions != nil { MacFileSwitch().padding(Space.l).ground(.card) }
        if let workJournal { workJournal() }
        showTime.padding(.horizontal, Space.page).padding(.top, Space.xl)
        HelperRows(macs: macs.value?.nodes ?? []) { go(.helper($0)) }
        OtherDevices(
          workspace: workspace, stage: stage, roster: roster,
          helpers: Set(macs.value?.nodes.map(\.id) ?? []))
        AddMac(workspace: workspace, stage: stage, takesHelpers: macs.value?.open == true)
      }
    } buttons: {
      if workspace.approving.canPairAgain {
        Pill("Pair again", size: .large, id: "device.pair_again") { client?.pairAgain() }
          // An iPhone goes to the Mac itself for it.
          .disabled(!Compat.isPhone && !workspace.link.isLive)
      }
      if let client { Unpair(id: "device.unpair") { await client.leave(about: $0) } }
    }
    .task { await workspace.lookForHost() }
    .rereads(workspace, stage, on: workspace.news.devices) {
      await macs.read("/nodes", of: workspace)
    }
  }

  private var showTime: some View {
    Sentence {
      Text("Something from the vault stays on the screen for").font(Letters.message)
      InlinePill("\(ShowTime.seconds(seconds)) seconds", id: "device.show_time") {
        Picker("How long", selection: $seconds) {
          ForEach(VaultDesk.times, id: \.self) { Text("\($0) seconds").tag($0) }
        }
        .pickerStyle(.inline)
      }
    }
  }
}

/// A page with its name in the header, a head or a list, and buttons at the foot or in the header.
struct SidePage<Content: View, Buttons: View, Tools: View>: View {
  private let title: LocalizedStringKey
  private let id: String
  private let isList: Bool
  private let content: Content
  private let buttons: Buttons
  private let tools: Tools
  private let isSheet: Bool
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var textSize

  /// `isSheet`: it lies over another page, so it is closed and not left.
  init(
    _ title: LocalizedStringKey, id: String, isList: Bool = false, isSheet: Bool = false,
    @ViewBuilder content: () -> Content,
    @ViewBuilder buttons: () -> Buttons = { EmptyView() },
    @ViewBuilder tools: () -> Tools = { EmptyView() }
  ) {
    self.title = title
    self.id = id
    self.isList = isList
    self.isSheet = isSheet
    self.content = content()
    self.buttons = buttons()
    self.tools = tools()
  }

  var body: some View {
    ScrollView {
      content.padding(.top, Compat.isPhone || isList ? 0 : Space.xxl).padding(.bottom, Space.xl)
        .pageWidth()
      if textSize.isAccessibilitySize { StepButtons { buttons }.padding(.bottom, Space.xl) }
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        if Compat.isPhone, !isSheet {
          RoundButton("Back", "chevron.left", id: "header.back") { dismiss() }
        }
        TitlePill(title)
      } trailing: {
        tools
        if isSheet { RoundButton("Close", "xmark", id: "\(id).close") { dismiss() } }
      }
      .padding(.bottom, Space.tight)
    }
    .safeAreaInset(edge: .bottom) {
      if !textSize.isAccessibilitySize { foot }
    }
    .background(Tint.canvas)
    .accessibilityElement(children: .contain).accessibilityIdentifier(id)
  }

  /// What scrolls ends above the buttons: a pale one would let it shine through.
  private var foot: some View {
    Group(subviews: buttons) { all in
      if !all.isEmpty {
        StepButtons { all }
          .padding(.top, Space.ten).frame(maxWidth: .infinity).background(Tint.canvas)
          // A line that is half behind the edge fades, so that it reads as more to come and not as cut.
          .overlay(alignment: .top) {
            LinearGradient(
              colors: [Tint.canvas.opacity(0), Tint.canvas], startPoint: .top, endPoint: .bottom
            )
            .frame(height: Space.xxl).offset(y: -Space.xxl)
            .allowsHitTesting(false).accessibilityHidden(true)
          }
          .accessibilityElement(children: .contain).accessibilityIdentifier("page.foot")
      }
    }
  }
}
