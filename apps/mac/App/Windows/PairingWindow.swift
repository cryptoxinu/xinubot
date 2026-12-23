import CoreImage.CIFilterBuiltins
import SwiftUI
import XinuProtocol

/// The code for a new phone, for as long as it is good. It is in no screen capture and in no file.
struct PairingWindow: View {
  let model: HostModel
  @State private var code: PairingBegun?
  @State private var fault: String?
  @State private var turn = 0

  var body: some View {
    VStack(spacing: 16) {
      if let code {
        if let image = Self.picture(code.qr) {
          Image(decorative: image, scale: 1).interpolation(.none).resizable()
            .frame(width: 240, height: 240).padding(12)
            .background(.white, in: .rect(cornerRadius: 12))
            .accessibilityLabel("Pairing code")
        }
        if model.core.monitor.inputs().startedWith?.name == nil {
          Label(
            "A phone cannot reach this Mac yet. Health says what to do.",
            systemImage: "exclamationmark.triangle")
        } else {
          Text("Scan this with Xinu Bot on your iPhone.").font(.headline)
        }
        Text(
          "Good for \(Text(code.expiresAt.date, style: .timer)). Both screens then show six digits."
        )
        .foregroundStyle(.secondary).multilineTextAlignment(.center)
      } else if let fault {
        ContentUnavailableView {
          Label("No Code", systemImage: "qrcode")
        } description: {
          Text(fault)
        } actions: {
          Button("Try Again") { turn += 1 }
        }
      } else {
        ProgressView()
      }
    }
    .padding(24)
    .frame(width: 340, height: 380)
    .background(PrivateWindow())
    .task(id: turn) { await show() }
  }

  private func show() async {
    fault = nil
    let pairing = model.core.service.pairing
    guard let daemon = try? model.core.daemon() else {
      fault = "Xinu Bot is not running."
      return
    }
    do {
      let new = try await pairing.open(daemon)
      code = new
      try await Task.sleep(until: .now + .seconds(new.expiresAt.date.timeIntervalSinceNow))
      fault = "The code is no longer good."
    } catch is CancellationError {
    } catch {
      fault = "Xinu Bot could not make a code."
    }
    code = nil
    // Also when the window was closed, which cancels this task.
    await Task { await pairing.close(daemon) }.value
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
