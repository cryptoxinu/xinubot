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

public struct PairingScreen: View {
  private let pairing: Pairing
  private let scanner: CodeScanner
  private let close: () -> Void
  private let remove: () -> Void
  /// Then the camera says what helps, and there is no code to look for.
  @State private var isRefused = false
  @Environment(\.colorScheme) private var scheme
  @Environment(\.dynamicTypeSize) private var textSize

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
    case .failed(let failure) where failure == .notTheSameMac || failure == .alreadyPaired:
      another(failure)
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
      // With large letters the words about a restore would end behind the buttons.
      if !(textSize.isAccessibilitySize
        && (pairing.reason == .afterRestore || pairing.hasNewSigningKey))
      {
        FirstPlace.number { number(digits) }.ignoresSafeArea()
      }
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
      if pairing.reason == .afterRestore { restored }
      if pairing.hasNewSigningKey {
        Text(
          "Your Mac signs with a new key. That is right if you made one there. If you did not, choose No."
        )
        .font(Letters.second).foregroundStyle(Tint.ink)
        .fixedSize(horizontal: false, vertical: true).padding(.top, Space.l)
        .accessibilityIdentifier("pairing.new_key")
      }
    }
    .multilineTextAlignment(.center).padding(.horizontal, Space.xl)
    .frame(maxWidth: .infinity)
  }

  /// What the restored Mac changes on this device, before the owner says yes (L34 rule 32).
  private var restored: some View {
    VStack(spacing: Space.card) {
      Text(
        "This Mac came back from a backup. Your talks are read from it again, and what you wrote here stays."
      )
      if pairing.waiting > 0 {
        Text(Self.waiting(pairing.waiting)).accessibilityIdentifier("pairing.waiting_here")
      }
      earlier
    }
    .font(Letters.second).foregroundStyle(Tint.text2)
    .fixedSize(horizontal: false, vertical: true)
    .padding(.top, Space.l)
  }

  @ViewBuilder private var earlier: some View {
    switch pairing.earlier {
    case .quiet: EmptyView()
    case .answers, .pausing, .notPaused:
      Text("Your earlier Mac still answers. With both at work, things can happen twice.")
        .foregroundStyle(Tint.ink)
      if pairing.earlier == .notPaused {
        Text("It did not take the pause.").foregroundStyle(Tint.danger)
      }
      WordButton("Pause the earlier Mac", .ink, id: "pairing.pause_earlier") {
        Task { await pairing.pauseEarlier() }
      }
      .frame(minHeight: Size.touch).disabled(pairing.earlier == .pausing)
    case .paused: Text("Your earlier Mac is paused.").foregroundStyle(Tint.ink)
    }
  }

  static func waiting(_ count: Int) -> LocalizedStringKey {
    count == 1
      ? "1 message waits here until you send it."
      : "\(count) messages wait here until you send them."
  }

  // MARK: When it does not work

  private func failed(_ failure: PairingFailure) -> some View {
    Steps {
      Hero(.app, state: .asleep, title: Text("Not paired"))
      Text(Self.words(failure)).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("pairing.failure")
    } buttons: {
      Pill("Scan again", size: .large, id: "pairing.again") { pairing.again() }
    }
  }

  /// What is here belongs to one Mac. The way out is its own code, or an empty device.
  private func another(_ failure: PairingFailure) -> some View {
    Steps {
      Hero(.app, state: .waiting, title: Text("Another Mac"))
      Text(Self.words(failure)).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("pairing.failure")
      if let lost = Self.lost(messages: pairing.waiting, texts: pairing.unsent) {
        Text(lost).foregroundStyle(Tint.ink).accessibilityIdentifier("pairing.lost")
      }
    } buttons: {
      Pill("Scan another code", size: .large, id: "pairing.again") { pairing.again() }
      Unpair(id: "pairing.remove", remove: remove)
    }
  }

  /// What goes with the pairing, said before the owner chooses that way out.
  static func lost(messages: Int, texts: Int) -> LocalizedStringKey? {
    var parts: [String] = []
    if messages > 0 { parts.append(messages == 1 ? "1 message" : "\(messages) messages") }
    if texts > 0 {
      parts.append(texts == 1 ? "1 text you did not send" : "\(texts) texts you did not send")
    }
    guard !parts.isEmpty else { return nil }
    return
      "Unpairing also removes what waits here: \(parts.joined(separator: " and ")). Copy first what you want to keep."
  }

  static func words(_ failure: PairingFailure) -> LocalizedStringKey {
    switch failure {
    case .notACode: "This is not a code from Xinu Host."
    case .wrongKey:
      "The computer that answered is not the one that showed this code. Nothing was sent to it."
    case .alreadyPaired:
      "This \(Compat.deviceWord) still belongs to a Mac. Unpair it first, then scan again."
    case .notTheSameMac:
      "This Mac could not show that it is the one you paired with, so it was told nothing about this \(Compat.deviceWord). If it came back from a backup, that backup may be older than this pairing. Then unpair here, and scan its code again."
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
