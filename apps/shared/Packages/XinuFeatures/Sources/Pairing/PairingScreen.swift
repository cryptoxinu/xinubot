import Look
import SwiftUI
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

/// The camera of the platform says with it that it may not look.
public struct CameraRefused: PreferenceKey {
  public static let defaultValue = false
  public static func reduce(value: inout Bool, nextValue: () -> Bool) {
    value = value || nextValue()
  }
}

public struct PairingScreen: View {
  private let pairing: Pairing
  private let scanner: CodeScanner
  private let close: () -> Void
  private let remove: () -> Void
  /// Then the camera says what helps, and there is no code to look for.
  @State private var isRefused = false
  @Environment(\.colorScheme) private var scheme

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
    step
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .animation(Motion.calm(Motion.settle), value: pairing.step)
      .safeAreaBar(edge: .top, spacing: 0) {
        HeaderBar(isOverPicture: pairing.step == .scan) {
          RoundButton(
            "Cancel", pairing.step == .scan ? "xmark" : "chevron.left", id: "pairing.cancel",
            action: close)
        }
        .environment(\.colorScheme, pairing.step == .scan ? .dark : scheme)
      }
      .background { ground.ignoresSafeArea() }
      .preferredColorScheme(pairing.step == .scan ? .dark : nil)
  }

  @ViewBuilder private var ground: some View {
    if pairing.step == .scan { camera } else { Tint.canvas }
  }

  @ViewBuilder private var step: some View {
    switch pairing.step {
    case .scan: if isRefused { Color.clear } else { hint }
    case .claiming:
      Steps {
        Hero(.app, state: .working, title: Text("Checking that this is your Mac"))
      } buttons: {
      }
    case .unproven: unproven
    case .match(let digits): match(digits)
    case .waiting:
      Steps {
        Hero(
          .app, state: .waiting, title: Text("Now confirm on your Mac"),
          line: Text("Nothing is paired until both sides have said yes."))
      } buttons: {
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("pairing.waiting")
    case .done:
      Steps {
        Hero(.app, state: .done, title: Text("Paired"))
      } buttons: {
      }
      .sensoryFeedback(.success, trigger: true)
    case .failed(.alreadyPaired): alreadyPaired
    case .failed(let failure): failed(failure)
    }
  }

  // MARK: The code

  private var camera: some View {
    ZStack {
      Tint.camera
      scanner.view { text in
        Task { await pairing.scanned(text, deviceName: Compat.deviceName) }
      }
      .onPreferenceChange(CameraRefused.self) { isRefused = $0 }
      if !isRefused {
        Viewfinder().accessibilityElement().accessibilityLabel("Camera, looking for the code")
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("pairing.scan")
  }

  private var hint: some View {
    FirstPlace.hint {
      VStack(spacing: Space.xs) {
        Text("Point at the code on your Mac").font(Letters.heading).foregroundStyle(Tint.onCamera)
          .accessibilityAddTraits(.isHeader)
        Text("Xinu Host › Pair a phone").font(Letters.message).foregroundStyle(Tint.onCameraLine)
      }
      .multilineTextAlignment(.center).overCamera().padding(.horizontal, Space.xl)
      .frame(maxWidth: .infinity)
    }
    .ignoresSafeArea()
    .allowsHitTesting(false)
  }

  private func match(_ digits: String) -> some View {
    ViewThatFits(in: .vertical) {
      FirstPlace.number { number(digits) }.ignoresSafeArea()
      ScrollView { number(digits).padding(.vertical, Space.xl) }
    }
    .safeAreaInset(edge: .bottom) {
      StepButtons {
        Pill("They match", size: .large, id: "pairing.match") {
          Task { await pairing.answer(match: true) }
        }
        WordButton("No, cancel", id: "pairing.no") {
          Task { await pairing.answer(match: false) }
        }
        .frame(minHeight: Size.touch)
      }
    }
  }

  private func number(_ digits: String) -> some View {
    VStack(spacing: Corner.menu) {
      Text("Same number on your Mac?").font(Letters.message).foregroundStyle(Tint.text2)
        .accessibilityAddTraits(.isHeader)
      Text(verbatim: "\(digits.prefix(3)) \(digits.dropFirst(3))")
        .font(Letters.digits).tracking(Tracking.digits).foregroundStyle(Tint.ink)
        .lineLimit(1).minimumScaleFactor(Fade.shrink)
        .accessibilityLabel(digits.map(String.init).joined(separator: " "))
        .accessibilityIdentifier("pairing.digits")
    }
    .multilineTextAlignment(.center).padding(.horizontal, Space.xl)
    .frame(maxWidth: .infinity)
  }

  // MARK: When it does not work

  /// The code was right, but the Mac behind it does not know this device.
  private var unproven: some View {
    Steps {
      Hero(.app, state: .waiting, title: Text("This Mac does not know this \(Compat.deviceWord)"))
      Text(
        "It was told nothing. Maybe you paired after the backup was made, or this is another Mac. You can pair as a new device. What you have not sent stays here for you to copy."
      )
      .foregroundStyle(Tint.text2).accessibilityIdentifier("pairing.unproven")
    } buttons: {
      Pill("Pair as a new device", size: .large, id: "pairing.as_new") {
        Task { await pairing.goOnAsNewDevice() }
      }
    }
  }

  private func failed(_ failure: PairingFailure) -> some View {
    Steps {
      Hero(.app, state: .asleep, title: Text("Not paired"))
      Text(Self.words(failure)).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("pairing.failure")
    } buttons: {
      Pill("Scan again", size: .large, id: "pairing.again") { pairing.again() }
    }
  }

  private var alreadyPaired: some View {
    Steps {
      Hero(.app, state: .waiting, title: Text("Unpair first"))
      Text(Self.words(.alreadyPaired)).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("pairing.failure")
    } buttons: {
      Pill("Scan another code", size: .large, id: "pairing.again") { pairing.again() }
      Unpair(id: "pairing.remove", remove: remove)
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

/// Ends the pairing and removes what it left here, after one question.
struct Unpair: View {
  let id: String
  let remove: () -> Void
  @State private var asks = false

  var body: some View {
    WordButton("Unpair this \(Compat.deviceWord)", .danger, id: id) { asks = true }
      .frame(minHeight: Size.touch)
      .confirmationDialog(
        "Unpair and remove everything from this \(Compat.deviceWord)?", isPresented: $asks,
        titleVisibility: .visible
      ) {
        Button("Remove everything", role: .destructive, action: remove)
      } message: {
        Text("What you have not sent yet is lost. Your bots and your talks stay on the Mac.")
      }
  }
}
