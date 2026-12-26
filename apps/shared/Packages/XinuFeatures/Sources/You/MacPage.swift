import Look
import SwiftUI
import XinuCompat
import XinuSync

/// Whether the Mac is there, and what helps when it is not.
struct MacPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let update: () -> Void

  /// On the Mac "This Mac" is the one with this window, and the bots may live on another.
  static let title: LocalizedStringKey = Compat.isPhone ? "This Mac" : "Your bots’ Mac"

  var body: some View {
    let trouble = LinkWords(workspace.link)
    SidePage(Self.title, id: "mac") {
      VStack(spacing: Space.l) {
        if let trouble {
          Hero(
            face, state: workspace.link == .connecting ? .waiting : .asleep,
            title: Text(trouble.title), line: Text(trouble.words))
          if let lastSeen = workspace.lastSeen {
            Text(verbatim: lastSeen).font(Letters.small).foregroundStyle(Tint.text2)
          }
        } else {
          Hero(
            face, state: .done, title: Text("Everything works"),
            line: Text(
              Compat.isPhone
                ? "Your Mac is connected, and what you see here is up to date."
                : "Your bots are connected, and what you see here is up to date."))
        }
      }
    } buttons: {
      LinkHelp(workspace: workspace, done: {}, update: update)
    }
  }

  private var face: BotFace { roster.pinned.first?.face ?? .app }
}

/// What this device may do, and how it ends.
struct DevicePage: View {
  let workspace: Workspace
  @Environment(Client.self) private var client: Client?

  var body: some View {
    SidePage("This \(Compat.deviceWord)", id: "device") {
      Hero(
        .app, state: workspace.canApprove ? .idle : .waiting,
        title: Text(
          workspace.canApprove
            ? "This \(Compat.deviceWord) can approve" : "This \(Compat.deviceWord) cannot approve"),
        line: Text(
          workspace.canApprove
            ? "What you approve is signed here with \(Compat.isPhone ? "your face or finger" : "Touch ID"). The app locks when you have been away for five minutes."
            : "The face or finger that it knows has changed. You can still read, write and say no. Pair again to approve."
        ))
    } buttons: {
      if !workspace.canApprove {
        Pill("Pair again", size: .large, id: "device.pair_again") {
          client?.beginPairing(.newKeys)
        }
      }
      if let client { Unpair(id: "device.unpair") { Task { await client.wipe() } } }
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
      if !textSize.isAccessibilitySize { StepButtons { buttons } }
    }
    .background(Tint.canvas)
    .accessibilityElement(children: .contain).accessibilityIdentifier(id)
  }
}
