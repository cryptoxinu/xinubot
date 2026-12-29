import Look
import XinuProtocol

/// The one place that gives a company of models its face, so that a way to a sign-in and the sign-in that it makes look
/// the same: the first letter of the name as the owner reads it, on the colour of the company. It is no company's logo.
struct CompanyFace: Equatable {
  let letter: Character
  let colour: UInt32

  init(_ signIn: ModelSignIn) {
    // What the owner calls an address of their own says nothing of who is there, also when it is the name of a company.
    self.init(signIn.label, signIn.address == nil ? signIn.vendor : nil)
  }

  init(_ door: ModelDoor) {
    self.init(door.name, door.asks.contains(.name) ? nil : Self.company(behind: door.id))
  }

  private init(_ name: String, _ company: String?) {
    letter = name.first ?? "?"
    colour = company.flatMap { Self.colours[$0] } ?? Self.anyOther
  }

  static let colours = CompanyColours.known
  static let anyOther = CompanyColours.anyOther

  /// A door is called by its company, or by the program of the plan: "openai-key", "codex-plan".
  private static func company(behind door: String) -> String {
    let name = door.split(separator: "-").dropLast().joined(separator: "-")
    return ["codex": "openai", "antigravity": "google"][name] ?? name
  }
}

extension VaultFace {
  init(of signIn: ModelSignIn) { self.init(CompanyFace(signIn)) }
  init(of door: ModelDoor) { self.init(CompanyFace(door)) }

  private init(_ face: CompanyFace) { self.init(.letter(face.letter, face.colour)) }
}
