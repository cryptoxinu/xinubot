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
        here
        leave
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("offer.over")
    case .asking:
      Steps {
        Hero(.app, state: .working, title: Text("Asking Xinu Host"))
      } buttons: {
        leave
      }
    case .match(let digits): compare(digits)
    case .waiting:
      Steps {
        Hero(
          .app, state: .working, title: Text("Now confirm in Xinu Host"),
          line: Text("Its window on this Mac asks for Touch ID or your password."))
      } buttons: {
        leave
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("offer.waiting")
    case .joining, .done:
      Steps {
        Hero(
          .app, state: .working,
          title: Text(offering.isRenewal ? "This Mac can approve" : "This Mac was let in"))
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
        here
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
      here
      leave
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("offer.code")
  }

  /// Xinu Host shows the same number in a window of its own.
  private func compare(_ digits: String) -> some View {
    Steps {
      Text("Same number in the window of Xinu Host?").font(Letters.message)
        .foregroundStyle(Tint.text2).accessibilityAddTraits(.isHeader)
      SixDigits(digits, id: "offer.digits")
    } buttons: {
      Pill("They match", size: .large, id: "offer.match") { offering.answer(match: true) }
      WordButton("They differ", id: "offer.differ") { offering.answer(match: false) }
        .keyboardShortcut(.cancelAction).frame(minHeight: Size.touch)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("offer.compare")
  }

  private func drawn(_ code: String) -> String {
    #if DEBUG
      inventedCode ?? code
    #else
      code
    #endif
  }

  private var approval: LocalizedStringKey {
    if offering.isRenewal {
      return "It approves with Touch ID again. Everything else stays as it is."
    }
    if offering.willApprove { return "This Mac will be able to approve with Touch ID too." }
    return offering.hasHost
      ? "Xinu Host runs on this Mac, so it approves nothing. Your iPhone does."
      : "This Mac has no Touch ID to approve with. Your iPhone keeps doing that."
  }

  private var again: some View {
    Pill("Show a new code", size: .large, id: "offer.again") { offering.show() }
  }

  /// Only while no iPhone can approve. Xinu Host knows whether that is so, and says no otherwise.
  @ViewBuilder private var here: some View {
    if offering.canPairHere {
      WordButton("Pair with Xinu Host on this Mac", .ink, id: "offer.here") { offering.pairHere() }
        .frame(minHeight: Size.touch)
    }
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
    case .hostForged:
      "The Xinu Host on this Mac is not signed as it should be, so nothing was handed to it. Install it again."
    case .hostSilent: "Xinu Host does not answer. Open it on this Mac, then try again."
    case .hostRefused:
      "Xinu Host did not let this app in. If you have an iPhone with Xinu Bot, add this Mac there."
    case .differed:
      "The numbers were not the same, so nothing was paired. Try once more. If it happens again, restart this Mac."
    case .noSensor:
      "Touch ID cannot be reached. Open the lid, or lock this Mac and unlock it with its password. Then show a new code."
    case .anotherHost:
      "Your iPhone let this Mac into another computer than the one it knew, and that one could not show that it came back from its backup. To go on there, unpair this Mac first. Nothing was sent to it."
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
