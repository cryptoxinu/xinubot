import CoreImage.CIFilterBuiltins
import Look
import SwiftUI
import XinuCompat
import XinuSync

#if DEBUG
  extension EnvironmentValues {
    /// A picture of the page shows this in the place of the true code, which is another each time.
    @Entry public var inventedCode: String?
  }
#endif

/// A Mac has no camera for a code. It shows its own, and the owner's iPhone lets it in.
struct OfferScreen: View {
  let offering: Offering
  let cancel: () -> Void
  #if DEBUG
    @Environment(\.inventedCode) private var inventedCode
  #endif

  var body: some View {
    step
      .animation(Motion.calm(Motion.settle), value: offering.step)
      .leftOutOfCaptures()
  }

  @ViewBuilder private var step: some View {
    switch offering.step {
    case .making:
      Steps {
        Hero(.app, state: .working, title: Text("Making a code"))
      } buttons: {
        leave
      }
    case .shown(let code, _): shown(code)
    case .over:
      Steps {
        Hero(
          .app, state: .asleep, title: Text("This code has run out"),
          line: Text("Each code is good for two minutes and for one Mac."))
      } buttons: {
        again
        leave
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("offer.over")
    case .joining, .done:
      Steps {
        Hero(.app, state: .working, title: Text("Your iPhone let this Mac in"))
      } buttons: {
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("offer.joining")
    case .failed(let failure):
      Steps {
        Hero(.app, state: .asleep, title: Text("Not paired"))
        Text(Self.words(failure)).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("offer.failure")
      } buttons: {
        if failure != .notBuilt { again }
        leave
      }
    }
  }

  private func shown(_ code: String) -> some View {
    Steps {
      HeroWords(
        title: Text("Scan this with your iPhone"),
        line: Text("In Xinu Bot there: You › This phone › Add a Mac"))
      CodePicture(text: drawn(code)).padding(.vertical, Space.s)
      Text(approval).foregroundStyle(Tint.ink).accessibilityIdentifier("offer.approval")
      Text("The code is good for two minutes.").font(Letters.second).foregroundStyle(Tint.text2)
    } buttons: {
      leave
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("offer.code")
  }

  private func drawn(_ code: String) -> String {
    #if DEBUG
      inventedCode ?? code
    #else
      code
    #endif
  }

  private var approval: LocalizedStringKey {
    if offering.willApprove { return "This Mac will be able to approve with Touch ID too." }
    return offering.hasHost
      ? "Xinu Host runs on this Mac, so it approves nothing. Your iPhone does."
      : "This Mac has no Touch ID to approve with. Your iPhone keeps doing that."
  }

  private var again: some View {
    Pill("Show a new code", size: .large, id: "offer.again") { offering.show() }
  }

  private var leave: some View {
    WordButton("Cancel", id: "offer.cancel", action: cancel)
      .keyboardShortcut(.cancelAction).frame(minHeight: Size.touch)
  }

  static func words(_ failure: OfferFailure) -> LocalizedStringKey {
    switch failure {
    case .notBuilt:
      "Pairing a Mac comes with one of the next versions. Until then your iPhone has all your bots."
    case .noWay:
      "Nobody can reach this Mac right now. Check that it has internet, then show a new code."
    case .wrongKey:
      "The computer that called is not the one your iPhone let this Mac into. Nothing was sent to it."
    case .tooOld(.app): "This app is too old for your bot’s computer. Update it first."
    case .tooOld(.daemon):
      "Xinu Host on your bot’s computer is too old for this app. Update it there first."
    case .clock:
      "The clock of this Mac is wrong. Let the Mac set it by itself in System Settings, then show a new code."
    case .refused: "This Mac could not make or keep its keys. Restart it if this stays."
    }
  }
}

/// Dark on light in both modes: many cameras read no other code.
private struct CodePicture: View {
  let text: String

  var body: some View {
    if let image = Self.image(of: text) {
      Image(decorative: image, scale: 1).interpolation(.none).resizable()
        .colorMultiply(Tint.paper)
        .frame(width: Size.Mac.code, height: Size.Mac.code).padding(Space.l)
        .background(Tint.paper, in: .rect(cornerRadius: Corner.card))
        .accessibilityElement().accessibilityLabel("A code for the camera of your iPhone")
    }
  }

  /// An offer is long. The least correction keeps its squares large, and nothing covers a part of a screen.
  private static func image(of text: String) -> CGImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(text.utf8)
    filter.correctionLevel = "L"
    return filter.outputImage.flatMap { CIContext().createCGImage($0, from: $0.extent) }
  }
}
