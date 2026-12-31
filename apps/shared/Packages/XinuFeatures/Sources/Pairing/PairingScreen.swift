import Look
import SwiftUI
import XinuCompat
import XinuProtocol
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
  private let leave: ([WhoseDevice]) async -> [OpenDevice]
  /// Then the camera says what helps, and there is no code to look for.
  @State private var isRefused = false
  @Environment(\.colorScheme) private var scheme
  @Environment(\.dynamicTypeSize) private var textSize
  #if DEBUG
    /// The number in a picture: that of two true keys is another one each time.
    var sample: String?
  #endif

  /// `leave` ends the present pairing with everything it left on this device.
  public init(
    pairing: Pairing, scanner: CodeScanner, close: @escaping () -> Void,
    leave: @escaping ([WhoseDevice]) async -> [OpenDevice]
  ) {
    self.pairing = pairing
    self.scanner = scanner
    self.close = close
    self.leave = leave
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
    case .notice(let notice): JoiningNotice(notice: notice) { pairing.hasRead() }
    case .recovery(let fault):
      RecoveryQuestion(fault: fault) { key in Task { await pairing.prove(typed: key) } }
    case .scan: if isRefused { Color.clear } else { hint }
    case .claiming:
      Steps {
        Hero(
          .app, state: .working,
          title: pairing.host == nil
            ? Text("Checking that this is your Mac") : Text("Checking that this is your bot"))
      } buttons: {
      }
    case .unproven: unproven
    case .match(let digits):
      #if DEBUG
        match(sample ?? digits)
      #else
        match(digits)
      #endif
    case .waiting:
      Steps {
        Hero(
          .app, state: .waiting,
          title: pairing.host == nil
            ? Text("Now confirm on your Mac") : Text("Now confirm on the computer of your bot"),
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
    case .failed(.alreadyPaired): another
    case .failed(let failure): failed(failure)
    }
  }

  // MARK: The code

  private var camera: some View {
    CodeCamera(scanner: scanner, isRefused: $isRefused) { text in
      Task { await pairing.scanned(text, deviceName: Compat.deviceName) }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("pairing.scan")
  }

  private var hint: some View {
    CameraHint(
      title: pairing.host == nil
        ? "Point at the code on your Mac" : "Point at the code on the computer of your bot",
      line: "Xinu Host › Pair a phone")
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
      (pairing.host == nil
        ? Text("Same number on your Mac?") : Text("Same number on that computer?"))
        .font(Letters.message).foregroundStyle(Tint.text2)
        .accessibilityAddTraits(.isHeader)
      SixDigits(digits, id: "pairing.digits")
      Text(verbatim: Self.role(pairing.host)).font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("pairing.role")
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

  /// Whose bot the code belongs to. The computer shows the same beside its digits (R-255).
  static func role(_ host: String?) -> String {
    host.map { "A bot that \($0) hosts for you" } ?? "Your own bot"
  }

  /// What the restored Mac changes on this device, before the owner says yes (L34 rule 32).
  private var restored: some View {
    VStack(spacing: Space.card) {
      Text(
        "Your Mac came back from a backup. Your talks are read from it again, and what you wrote here stays."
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
    case .answers, .pausing, .notPaused, .unsure, .down:
      Text("Your earlier Mac still answers. With both at work, things can happen twice.")
        .foregroundStyle(Tint.ink)
      EarlierMacRefusal(state: pairing.earlier)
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

  /// The code was right, but the Mac behind it does not know this device.
  private var unproven: some View {
    Steps {
      Hero(.app, state: .waiting, title: Text("The Mac does not know this \(Compat.deviceWord)"))
      Text(
        "It was told nothing. Maybe you paired after the backup was made, or this is another Mac. You can pair as a new device. What you have not sent stays here for you to copy."
      )
      .foregroundStyle(Tint.text2).accessibilityIdentifier("pairing.unproven")
      if let lost = Self.lost(messages: pairing.waiting, texts: pairing.unsent) {
        Text(lost).foregroundStyle(Tint.ink).accessibilityIdentifier("pairing.lost")
      }
    } buttons: {
      Pill("Pair as a new device", size: .large, id: "pairing.as_new") {
        Task { await pairing.goOnAsNewDevice() }
      }
      WordButton("Scan another code", id: "pairing.again") { pairing.again() }
        .frame(minHeight: Size.touch)
      Unpair(id: "pairing.remove", leave: leave)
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

  /// What is here belongs to one Mac. The way out is its own code, or an empty device.
  private var another: some View {
    Steps {
      Hero(.app, state: .waiting, title: Text("Another Mac"))
      Text(Self.words(.alreadyPaired)).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("pairing.failure")
    } buttons: {
      Pill("Scan another code", size: .large, id: "pairing.again") { pairing.again() }
      Unpair(id: "pairing.remove", leave: leave)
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
    case .unreachable:
      "Cannot reach your bot’s computer. Check that it is on, and that this \(Compat.deviceWord) has internet."
    case .declined: "One side said no, or the time ran out. The new keys are gone."
    case .noFaceID: "Approving needs Face ID or Touch ID. Set it up in Settings first."
    case .tooOld(.app): "This app is too old for your bot’s computer. Update it first."
    case .tooOld(.daemon):
      "Xinu Host on your bot’s computer is too old for this app. Update it there first."
    case .notInvited:
      "This code is not of the bot that you were invited to, or somebody has it already. Nothing was paired. Ask the one who sent the invitation."
    case .noRecoveryKey:
      "This bot has an owner and no recovery key yet, so it lets no new device in. Make the key on the \(Compat.deviceWord) that has it now."
    case .refused: "Your Mac did not take this code. Show a new one and try again."
    }
  }
}
