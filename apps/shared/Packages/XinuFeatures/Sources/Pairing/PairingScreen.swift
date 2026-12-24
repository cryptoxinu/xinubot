import SwiftUI
import XinuCards
import XinuCompat
import XinuSync

/// The camera of the platform. It hands over each text it reads and nothing else: there is no field to paste into.
public struct CodeScanner {
  let view: @MainActor (@escaping (String) -> Void) -> AnyView

  public init<V: View>(@ViewBuilder _ view: @escaping @MainActor (@escaping (String) -> Void) -> V)
  {
    self.view = { AnyView(view($0)) }
  }
}

/// Before the first pairing.
public struct WelcomeScreen: View {
  private let wasRevoked: Bool
  private let start: () -> Void

  public init(wasRevoked: Bool, start: @escaping () -> Void) {
    self.wasRevoked = wasRevoked
    self.start = start
  }

  public var body: some View {
    Steps {
      Avatar(.app, size: Size.Avatar.page).padding(.bottom, Space.s)
      Text("Xinu Bot").font(Letters.hero).accessibilityAddTraits(.isHeader)
      if wasRevoked {
        Text(
          "This \(Compat.deviceWord) was removed on another device. Its keys and everything it held are gone."
        )
        .accessibilityIdentifier("welcome.revoked")
      }
      Text(
        "Your bots live on your own Mac. Pair this \(Compat.deviceWord) with it to talk to them and to approve what they do."
      )
      .foregroundStyle(Tint.text2)
    } buttons: {
      MainButton("Pair with your Mac", id: "welcome.pair", action: start)
    }
  }
}

public struct PairingScreen: View {
  private let pairing: Pairing
  private let scanner: CodeScanner
  private let close: () -> Void
  private let remove: () -> Void
  @State private var asksToRemove = false

  /// `remove` ends the present pairing with everything it left on this device.
  public init(
    pairing: Pairing, scanner: CodeScanner, close: @escaping () -> Void,
    remove: @escaping () -> Void
  ) {
    self.pairing = pairing
    self.scanner = scanner
    self.close = close
    self.remove = remove
  }

  public var body: some View {
    NavigationStack {
      step.animation(Motion.settle, value: pairing.step)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel", action: close).accessibilityIdentifier("pairing.cancel")
          }
        }
        .inlineTitle()
    }
  }

  @ViewBuilder private var step: some View {
    switch pairing.step {
    case .scan: scan
    case .claiming:
      Steps {
        ProgressView().controlSize(.large)
        Text("Checking that this is your Mac").foregroundStyle(Tint.text2)
      } buttons: {
      }
    case .match(let digits): match(digits)
    case .waiting:
      Steps {
        ProgressView().controlSize(.large)
        StepTitle("Now confirm on your Mac")
        Text("Nothing is paired until both sides have said yes.").foregroundStyle(Tint.text2)
      } buttons: {
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("pairing.waiting")
    case .done:
      Steps {
        StepMark(symbol: "checkmark.circle.fill", tint: Tint.text2)
        StepTitle("Paired")
      } buttons: {
      }
      .sensoryFeedback(.success, trigger: true)
    case .failed(.alreadyPaired): alreadyPaired
    case .failed(let failure): failed(failure)
    }
  }

  private var scan: some View {
    VStack(spacing: Space.l) {
      scanner.view { text in
        Task { await pairing.scanned(text, deviceName: Compat.deviceName) }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .clipped(to: .card)
      .accessibilityLabel("Camera, looking for the code")
      VStack(spacing: Space.xs) {
        Text("Scan the code on your Mac").font(Letters.lead).accessibilityAddTraits(.isHeader)
        Text("In Xinu Host, choose “Pair a phone”.").foregroundStyle(Tint.text2)
      }
      .multilineTextAlignment(.center)
    }
    .padding(Space.l)
    .accessibilityElement(children: .contain).accessibilityIdentifier("pairing.scan")
  }

  private func match(_ digits: String) -> some View {
    Steps {
      StepTitle("Does your Mac show the same number?")
      Text(verbatim: "\(digits.prefix(3)) \(digits.dropFirst(3))")
        .font(Letters.digits).monospacedDigit()
        .padding(.horizontal, Space.xl).padding(.vertical, Space.l)
        .ground(.field)
        .accessibilityLabel(digits.map(String.init).joined(separator: " "))
        .accessibilityIdentifier("pairing.digits")
      Text("If it does not, somebody else may be answering.").foregroundStyle(Tint.text2)
    } buttons: {
      MainButton("They match", id: "pairing.match") { Task { await pairing.answer(match: true) } }
      QuietButton("No", id: "pairing.no") { Task { await pairing.answer(match: false) } }
    }
  }

  private func failed(_ failure: PairingFailure) -> some View {
    Steps {
      if failure == .wrongKey {
        StepMark(symbol: "exclamationmark.octagon.fill", tint: Tint.danger)
      } else {
        StepMark(symbol: "xmark.circle.fill", tint: Tint.danger)
      }
      StepTitle("Not paired")
      Text(Self.words(failure)).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("pairing.failure")
    } buttons: {
      MainButton("Scan again", id: "pairing.again") { pairing.again() }
    }
  }

  private var alreadyPaired: some View {
    Steps {
      StepMark(symbol: "macbook.and.iphone", tint: Tint.ink)
      StepTitle("Unpair first")
      Text(Self.words(.alreadyPaired)).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("pairing.failure")
    } buttons: {
      MainButton("Scan another code", id: "pairing.again") { pairing.again() }
      QuietButton("Unpair this \(Compat.deviceWord)", id: "pairing.remove") {
        asksToRemove = true
      }
      .confirmationDialog(
        "Unpair and remove everything from this \(Compat.deviceWord)?", isPresented: $asksToRemove,
        titleVisibility: .visible
      ) {
        Button("Remove everything", role: .destructive, action: remove)
      } message: {
        Text("What you have not sent yet is lost. Your bots and your talks stay on the old Mac.")
      }
    }
  }

  static func words(_ failure: PairingFailure) -> LocalizedStringKey {
    switch failure {
    case .notACode: "This is not a code from Xinu Host."
    case .wrongKey:
      "The computer that answered is not the one that showed this code. Nothing was sent to it."
    case .alreadyPaired:
      "This code is from another Mac. This \(Compat.deviceWord) is already paired with one, and nothing was sent to the other. A Mac that was restored from a backup counts as another one too."
    case .unreachable:
      "Cannot reach your bot’s computer. Check that it is on, and that this \(Compat.deviceWord) has internet."
    case .declined: "One side said no, or the time ran out. The new keys are gone."
    case .noFaceID: "Approving needs Face ID or Touch ID. Set it up in Settings first."
    case .tooOld(.app): "This app is too old for your bot’s computer. Update it first."
    case .tooOld(.daemon):
      "Xinu Host on your bot’s computer is too old for this app. Update it there first."
    case .refused: "Your Mac did not take this code. Show a new one and try again."
    }
  }
}
