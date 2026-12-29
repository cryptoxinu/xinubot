import SwiftUI
import XinuSync

/// "Help Another Mac's Bots": the code of this Mac for the owner's phone, and afterwards how it stands.
struct HelperWindow: View {
  let desk: HelperDesk
  @State private var asksToLeave = false
  @State private var hasFailed = false

  var body: some View {
    ScrollView {
      VStack(spacing: 16) {
        if desk.mac.isPaired {
          helping
        } else if let offering = desk.mac.offering {
          code(offering)
        } else {
          Text(HelperDesk.words(desk.mac.state))
          if desk.mac.state != .unreadable {
            Button("Show a Code") { desk.mac.offer() }
          } else {
            leave
          }
        }
      }
      .multilineTextAlignment(.center)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity)
      .padding(24)
    }
    .scrollBounceBehavior(.basedOnSize)
    .frame(minWidth: 380, idealWidth: 420, minHeight: 460, idealHeight: 500)
    .background(PrivateWindow())
    .onAppear { if desk.mac.state == .alone { desk.mac.offer() } }
    .onDisappear { Task { await desk.mac.endOffer() } }
    .confirmationDialog("Stop helping your other Mac?", isPresented: $asksToLeave) {
      Button("Stop Helping", role: .destructive) {
        Task { do { try await desk.mac.leave() } catch { hasFailed = true } }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(
        "This Mac forgets the pairing and the devices of this house. Your phone shows it as away until you remove it there too."
      )
    }
    .alert("The pairing could not be removed from the Keychain.", isPresented: $hasFailed) {
      Button("OK") {}
    } message: {
      Text("Unlock this Mac and try again, or remove it on your phone.")
    }
  }

  // MARK: The code

  @ViewBuilder private func code(_ offering: Offering) -> some View {
    switch offering.step {
    case .shown(let text, let until):
      if let image = PairingWindow.picture(text) {
        Image(decorative: image, scale: 1).interpolation(.none).resizable()
          .frame(width: 240, height: 240).padding(12)
          .background(.white, in: .rect(cornerRadius: 12))
          .accessibilityLabel("Code of this Mac")
      }
      Text("Scan this with Xinu Bot on your iPhone.").font(.headline)
      Text("On the iPhone: You › This phone › Add a Mac")
      Text(
        "Good for \(Text(until, style: .timer)). This Mac may do nothing until you choose it on your iPhone."
      )
      .foregroundStyle(.secondary)
    case .over: again("The time of the code is over.", offering)
    case .failed(let why): again(HelperDesk.words(why), offering)
    default: ProgressView()
    }
  }

  private func again(_ why: String, _ offering: Offering) -> some View {
    ContentUnavailableView {
      Label("No Code", systemImage: "qrcode")
    } description: {
      Text(why)
    } actions: {
      Button("Make a New Code") { offering.show() }
    }
  }

  // MARK: Paired

  @ViewBuilder private var helping: some View {
    Image(systemName: desk.mac.state == .connected ? "checkmark.circle" : "circle.dotted")
      .font(.largeTitle).foregroundStyle(desk.mac.state == .connected ? .green : .secondary)
      .accessibilityHidden(true)
    Text(HelperDesk.words(desk.mac.state)).font(.headline)
    Text("What it may do is on your iPhone, on the page of this Mac.").foregroundStyle(.secondary)
    Toggle(
      "Use the things of the house in which this Mac is",
      isOn: Binding(
        get: { desk.isThereForHouse }, set: { isOn in Task { await desk.setsHouse(isOn) } }))
    if let lent = desk.lent { LentSwitches(desk: desk, lent: lent) }
    leave
  }
  private var leave: some View {
    Button("Stop Helping…", role: .destructive) { asksToLeave = true }
  }
}
