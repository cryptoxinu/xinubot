import Look
import SwiftUI
import XinuCompat
import XinuSync

/// Whether the Mac is there, and what helps when it is not.
struct MacPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let update: () -> Void

  var body: some View {
    let trouble = LinkWords(workspace.link)
    SidePage("This Mac", id: "mac") {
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
            line: Text("Your Mac is connected, and what you see here is up to date."))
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
  @AppStorage(ShowTime.key) private var seconds = VaultDesk.usualTime

  var body: some View {
    SidePage("This \(Compat.deviceWord)", id: "device") {
      Hero(
        .app, state: workspace.canApprove ? .idle : .waiting,
        title: Text(
          workspace.canApprove
            ? "This \(Compat.deviceWord) can approve" : "This \(Compat.deviceWord) cannot approve"),
        line: Text(
          workspace.canApprove
            ? "What you approve is signed here with your face or finger. The app locks when you have been away for five minutes."
            : "The face or finger that it knows has changed. You can still read, write and say no. Pair again to approve."
        ))
      showTime.padding(.horizontal, Space.page).padding(.top, Space.xl)
    } buttons: {
      if !workspace.canApprove {
        Pill("Pair again", size: .large, id: "device.pair_again") {
          client?.beginPairing(.newKeys)
        }
      }
      if let client { Unpair(id: "device.unpair") { Task { await client.wipe() } } }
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

/// A page with its name in the header, a head, and buttons at the foot.
struct SidePage<Content: View, Buttons: View>: View {
  private let title: LocalizedStringKey
  private let id: String
  private let content: Content
  private let buttons: Buttons
  private let isSheet: Bool
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var textSize

  /// `isSheet`: it lies over another page, so it is closed and not left.
  init(
    _ title: LocalizedStringKey, id: String, isSheet: Bool = false,
    @ViewBuilder content: () -> Content,
    @ViewBuilder buttons: () -> Buttons
  ) {
    self.title = title
    self.id = id
    self.isSheet = isSheet
    self.content = content()
    self.buttons = buttons()
  }

  var body: some View {
    ScrollView {
      content.padding(.bottom, Space.xl)
      if textSize.isAccessibilitySize { StepButtons { buttons }.padding(.bottom, Space.xl) }
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        if Compat.isPhone, !isSheet {
          RoundButton("Back", "chevron.left", id: "header.back") { dismiss() }
        }
        TitlePill(title)
      } trailing: {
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
