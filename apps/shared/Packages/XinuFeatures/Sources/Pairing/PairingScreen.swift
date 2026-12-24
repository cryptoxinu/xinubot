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
      Face(.app, size: Size.faceLarge).padding(.bottom, Space.s)
      Text("Xinu Bot").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
      if wasRevoked {
        Text(
          "This \(Compat.deviceWord) was removed on another device. Its keys and everything it held are gone."
        )
        .accessibilityIdentifier("welcome.revoked")
      }
      Text(
        "Your bots live on your own Mac. Pair this \(Compat.deviceWord) with it to talk to them and to approve what they do."
      )
      .foregroundStyle(Tint.quiet)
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
        Text("Checking that this is your Mac").foregroundStyle(Tint.quiet)
      } buttons: {
      }
    case .match(let digits): match(digits)
    case .waiting:
      Steps {
        ProgressView().controlSize(.large)
        Text("Now confirm on your Mac").font(.title2.bold()).accessibilityAddTraits(.isHeader)
        Text("Nothing is paired until both sides have said yes.").foregroundStyle(Tint.quiet)
      } buttons: {
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("pairing.waiting")
    case .done:
      Steps {
        Image(systemName: "checkmark.circle.fill").font(.largeTitle).imageScale(.large)
          .foregroundStyle(Tint.good).accessibilityHidden(true)
        Text("Paired").font(.title2.bold())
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
      .clipShape(.rect(cornerRadius: Corner.card))
      .accessibilityLabel("Camera, looking for the code")
      VStack(spacing: Space.xs) {
        Text("Scan the code on your Mac").font(.title3.bold()).accessibilityAddTraits(.isHeader)
        Text("In Xinu Host, choose “Pair a phone”.").foregroundStyle(Tint.quiet)
      }
      .multilineTextAlignment(.center)
    }
    .padding(Space.l)
    .accessibilityElement(children: .contain).accessibilityIdentifier("pairing.scan")
  }

  private func match(_ digits: String) -> some View {
    Steps {
      Text("Does your Mac show the same number?").font(.title2.bold())
        .accessibilityAddTraits(.isHeader)
      Text(verbatim: "\(digits.prefix(3)) \(digits.dropFirst(3))")
        .font(.system(.largeTitle, design: .rounded).bold()).monospacedDigit()
        .padding(.horizontal, Space.xl).padding(.vertical, Space.l)
        .background(Tint.well, in: .rect(cornerRadius: Corner.card))
        .accessibilityLabel(digits.map(String.init).joined(separator: " "))
        .accessibilityIdentifier("pairing.digits")
      Text("If it does not, somebody else may be answering.").foregroundStyle(Tint.quiet)
    } buttons: {
      MainButton("They match", id: "pairing.match") { Task { await pairing.answer(match: true) } }
      SecondButton("No", id: "pairing.no") { Task { await pairing.answer(match: false) } }
    }
  }

  private func failed(_ failure: PairingFailure) -> some View {
    Steps {
      Image(systemName: failure == .wrongKey ? "exclamationmark.octagon.fill" : "xmark.circle.fill")
        .font(.largeTitle).imageScale(.large)
        .foregroundStyle(failure == .wrongKey ? Tint.bad : Tint.warn).accessibilityHidden(true)
      Text("Not paired").font(.title2.bold()).accessibilityAddTraits(.isHeader)
      Text(Self.words(failure)).foregroundStyle(Tint.quiet)
        .accessibilityIdentifier("pairing.failure")
    } buttons: {
      MainButton("Scan again", id: "pairing.again") { pairing.again() }
    }
  }

  private var alreadyPaired: some View {
    Steps {
      Image(systemName: "macbook.and.iphone").font(.largeTitle).imageScale(.large)
        .foregroundStyle(Tint.accent).accessibilityHidden(true)
      Text("Unpair first").font(.title2.bold()).accessibilityAddTraits(.isHeader)
      Text(Self.words(.alreadyPaired)).foregroundStyle(Tint.quiet)
        .accessibilityIdentifier("pairing.failure")
    } buttons: {
      MainButton("Scan another code", id: "pairing.again") { pairing.again() }
      SecondButton("Unpair this \(Compat.deviceWord)", id: "pairing.remove") {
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

/// A calm page: a few words in the middle and its buttons at the bottom.
struct Steps<Content: View, Buttons: View>: View {
  @ViewBuilder let content: Content
  @ViewBuilder let buttons: Buttons

  var body: some View {
    GeometryReader { room in
      ScrollView {
        VStack(spacing: Space.l) { content }
          .multilineTextAlignment(.center)
          .padding(Space.xl)
          .frame(maxWidth: Size.reading)
          .frame(maxWidth: .infinity, minHeight: room.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .safeAreaInset(edge: .bottom) {
      VStack(spacing: Space.s) { buttons }
        .padding(.horizontal, Space.xl).padding(.bottom, Space.l)
        .frame(maxWidth: Size.reading)
    }
    .background(Compat.canvas)
  }
}

struct MainButton: View {
  let title: LocalizedStringKey
  let id: String
  let action: () -> Void

  init(_ title: LocalizedStringKey, id: String, action: @escaping () -> Void) {
    self.title = title
    self.id = id
    self.action = action
  }

  var body: some View {
    Button(action: action) {
      Text(title).font(.body.weight(.semibold)).frame(
        maxWidth: .infinity, minHeight: Space.xl + Space.s)
    }
    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
    .accessibilityIdentifier(id)
  }
}

struct SecondButton: View {
  let title: LocalizedStringKey
  let id: String
  let action: () -> Void

  init(_ title: LocalizedStringKey, id: String, action: @escaping () -> Void) {
    self.title = title
    self.id = id
    self.action = action
  }

  var body: some View {
    Button(action: action) {
      Text(title).font(.body.weight(.semibold)).frame(
        maxWidth: .infinity, minHeight: Space.xl + Space.s)
    }
    .buttonStyle(.bordered).buttonBorderShape(.capsule)
    .accessibilityIdentifier(id)
  }
}
