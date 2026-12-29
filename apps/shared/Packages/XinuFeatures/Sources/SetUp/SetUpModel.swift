import Observation
import XinuProtocol
import XinuSync

/// How far the Mac and the bots are, as the daemon works it out at every look.
@MainActor @Observable
final class SetUpModel {
  private(set) var rows: [SetupRow] = []
  /// The sign-in that waits for the owner's word on training, while the step about models is the next one.
  private(set) var unconfirmed: ModelSignIn?

  func read(from workspace: Workspace) async {
    // The Mac was set up for the real bots.
    guard !workspace.isTryOut else { return }
    guard let answer: SetupAnswer = try? await workspace.load("/setup") else { return }
    var found: ModelSignIn?
    if answer.rows.first(where: { $0.state == .next })?.name == .modelKey {
      // Without the sign-ins the step says what the daemon says, and leads to the list of them.
      found = (try? await workspace.modelDoors()).flatMap { Self.unconfirmed(in: $0.signIns) }
    }
    if rows != answer.rows { rows = answer.rows }
    if unconfirmed != found { unconfirmed = found }
  }

  /// A key may be allowed without the statement that its company does not train, and then gets only what is public. It
  /// is the reason that no bot answers in a space where nothing else has the statement either. A plan is not allowed
  /// without it, and the list of the sign-ins says so. One that is paused, lost or has failed answers nobody, whatever was
  /// said of it.
  static func unconfirmed(in signIns: [ModelSignIn]) -> ModelSignIn? {
    let answering = signIns.filter { $0.state == .works || $0.state == .limit }
    let confirmed = Set(
      answering.flatMap { signIn in
        let open = Set(onlyPublic(signIn))
        return (signIn.spaces ?? []).filter { !open.contains($0) }
      })
    return answering.first { $0.paid == .use && !confirmed.isSuperset(of: onlyPublic($0)) }
  }

  /// The spaces for which the statement is missing. An older daemon says only whether each of them has it.
  static func onlyPublic(_ signIn: ModelSignIn) -> [Slug] {
    signIn.onlyPublic ?? (signIn.trainsNot == true ? [] : signIn.spaces ?? [])
  }

  /// What the step about models asks for then. The words in quotation marks are those of the button on its sheet.
  static func ask(_ signIn: ModelSignIn) -> String {
    let spaces = NewBotWords.spaces(onlyPublic(signIn))
    return
      "Confirm that \(signIn.address ?? signIn.vendorName) does not train on what you send, under “Change what may use it”. Until then it gets only what is public from \(spaces)."
  }

  /// What the owner does now. Nil when nothing is left, or nothing that can be done yet.
  var next: SetupRow? { rows.first { $0.state == .next } }
  /// Until a bot answered for the first time the page opens by itself.
  var isUnfinished: Bool { rows.contains { $0.name == .ask && $0.state != .done } }
  /// The steps up to the first answer. The last of them waits for the others, and is one of them all the same.
  var left: Int {
    let steps = rows.prefix { $0.name != .ask }.count { $0.state == .next }
    return isUnfinished ? steps + 1 : steps
  }
  /// The Mac itself is not ready, so nothing that is written would be answered.
  var isBlocked: Bool { rows.contains { $0.name == .host && $0.state != .done } }
  func isDone(_ name: SetupRow.Name) -> Bool {
    rows.contains { $0.name == name && $0.state == .done }
  }
}

/// What each row is called: what is to be done, or that it is.
struct SetUpWords {
  let title: String
  let symbol: String

  /// `host`: who runs the computer, when it is not the owner.
  init(_ row: SetupRow, host: String? = nil) {
    let isDone = row.state == .done
    let isOwn = host == nil
    (title, symbol) =
      switch row.name {
      case .host:
        (
          isOwn
            ? (isDone ? "Your Mac is ready" : "Get your Mac ready")
            : (isDone ? "Its computer is ready" : "\(host ?? "") gets its computer ready"),
          "display"
        )
      case .pair: (isDone ? "This device is paired" : "Pair this device", "iphone")
      case .limits: ("What it may cost", "dollarsign.circle")
      case .modelKey: ("Who thinks for your bots", "brain")
      case .ask: ("Your first question", "bubble.left")
      case .secondDevice:
        (
          isDone ? "Two devices can approve" : "A second device that approves",
          "laptopcomputer.and.iphone"
        )
      case .access: ("What bots may do", "hand.raised")
      case .permissions:
        (isOwn ? "Permissions on your Mac" : "Permissions on its computer", "lock.shield")
      case .hostReady:
        (
          isOwn
            ? (isDone ? "Your Mac can be left alone" : "Leave your Mac alone")
            : (isDone ? "Its computer can be left alone" : "Its computer is looked after"),
          "powerplug"
        )
      case .backup: ("A backup", "externaldrive")
      case .recovery:
        (isDone ? "You have your recovery key" : "Make your recovery key", "key")
      case .accounts: ("Your accounts", "person.crop.circle")
      case .voices: ("How you write", "text.quote")
      case .unknown(let name): (name.replacing("_", with: " ").firstUpper, "circle")
      }
  }
}
