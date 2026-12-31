import CoreImage.CIFilterBuiltins
import HelperCore
import SwiftUI
import XinuProtocol

/// The code for a new phone, for as long as it is good. It is in no screen capture and in no file.
struct PairingWindow: View {
  let model: HostModel
  @State private var stage = PairingStage.none
  @State private var fault: String?
  /// Nothing but a new signing key helps, and the owner decides that.
  @State private var needsKey = false
  @State private var asksForKey = false
  @State private var turn = 0

  var body: some View {
    // It grows with its text, and scrolls when the owner's text size asks for more than the window has.
    ScrollView {
      VStack(spacing: 16) { content }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity)
        .padding(24)
    }
    .scrollBounceBehavior(.basedOnSize)
    .frame(minWidth: 380, idealWidth: 420, minHeight: 460, idealHeight: 500)
    .background(PrivateWindow())
    .task(id: turn) { await follow() }
  }

  @ViewBuilder private var content: some View {
    if let fault {
      again(fault)
    } else {
      switch stage {
      case .none: ProgressView()
      case .code(let code): scan(code)
      case .compare:
        Image(systemName: "iphone.and.arrow.forward").font(.largeTitle).accessibilityHidden(true)
        Text("Compare the six digits").font(.headline)
        Text("They stand in the window for the new device and on its screen. The code is used up.")
          .foregroundStyle(.secondary)
      case .done(let name):
        Image(systemName: "checkmark.circle").font(.largeTitle).foregroundStyle(.green)
          .accessibilityHidden(true)
        Text("\(name) is paired").font(.headline)
      case .ended(let why): again(why)
      }
    }
  }

  @ViewBuilder private func scan(_ code: PairingBegun) -> some View {
    if let image = Self.picture(code.qr) {
      Image(decorative: image, scale: 1).interpolation(.none).resizable()
        .frame(width: 240, height: 240).padding(12)
        .background(.white, in: .rect(cornerRadius: 12))
        .accessibilityLabel("Pairing code")
    }
    if model.inputs.link == nil && model.inputs.startedWith?.name == nil {
      Label(
        "A phone cannot reach this Mac yet. Health says what to do.",
        systemImage: "exclamationmark.triangle")
    } else {
      Text("Scan this with Xinu Bot on your iPhone.").font(.headline)
    }
    Text("Good for \(Text(code.expiresAt.date, style: .timer)). Both screens then show six digits.")
      .foregroundStyle(.secondary)
  }

  private func again(_ why: String) -> some View {
    ContentUnavailableView {
      Label("No Code", systemImage: "qrcode")
    } description: {
      Text(why)
    } actions: {
      if needsKey {
        Button("Make a New Key…") { asksForKey = true }
      } else {
        Button("Make a New Code") { turn += 1 }
      }
    }
    .confirmationDialog("Make a new key for this Mac?", isPresented: $asksForKey) {
      Button("Make a New Key") { Task { await replaceKey() } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(
        "Phones that are paired stay paired. Until each one scans a new code, it no longer believes what this Mac signs."
      )
    }
  }

  private func replaceKey() async {
    do {
      try await model.core.service.pairing.replaceSigningKey()
      turn += 1
    } catch { fault = Self.words(error) }
  }

  /// Shows what the desk says until the pairing is over or the window is closed.
  private func follow() async {
    (fault, stage, needsKey) = (nil, .none, false)
    let pairing = model.core.service.pairing
    guard let daemon = try? model.core.daemon() else {
      fault = "Xinu Bot is not running."
      return
    }
    do {
      _ = try await pairing.open(daemon)
      repeat {
        stage = await pairing.look()
        guard stage.isOpen else { return }
        try await Task.sleep(for: .seconds(1))
      } while true
    } catch is CancellationError {
      await pairing.close()
    } catch {
      needsKey = error as? HelperFailure == .signingKeyUnreadable
      fault = Self.words(error)
    }
  }

  /// A conflict says itself what is in the way. The state in Health may be a moment older or newer than that.
  static func words(_ error: any Error) -> String {
    switch error as? HelperFailure {
    case let failure? where failure.code == .conflict: failure.message
    case let failure? where failure.code == .hostLocked: "The Mac was locked."
    case let failure? where failure == .signingKeyUnreadable:
      "The key with which this Mac signs can no longer be read, so no phone can be paired. A new key helps."
    // Each message is written by us and holds no secret, so the owner reads what it was.
    case let failure?: "Xinu Bot could not make a code: \(failure.message)."
    case nil: "Xinu Bot could not make a code."
    }
  }

  static func picture(_ text: String) -> CGImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(text.utf8)
    filter.correctionLevel = "M"
    return filter.outputImage.flatMap { CIContext().createCGImage($0, from: $0.extent) }
  }
}

extension Millis {
  var date: Date { Date(timeIntervalSince1970: Double(self) / 1000) }
}

/// Leaves the window out of screen captures and recordings.
struct PrivateWindow: NSViewRepresentable {
  final class Marker: NSView {
    override func viewWillMove(toWindow window: NSWindow?) {
      super.viewWillMove(toWindow: window)
      window?.sharingType = .none
    }
  }
  func makeNSView(context: Context) -> Marker { Marker() }
  func updateNSView(_ view: Marker, context: Context) {}
}
