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

  /// White has 4.5 to 1 on each of them, and no two companies share one: ChatGPT and Claude begin with the same letter.
  static let colours: [String: UInt32] = [
    "claude": 0x735C1A, "openai": 0x337354, "ambient": 0x2B669E, "google": 0x9E2E4D,
  ]
  static let anyOther: UInt32 = 0x545C6B

  /// A door is called by its company, or by the program of the plan: "openai-key", "codex-plan".
  private static func company(behind door: String) -> String {
    let name = door.split(separator: "-").dropLast().joined(separator: "-")
    return name == "codex" ? "openai" : name
  }
}

extension VaultFace {
  init(of signIn: ModelSignIn) { self.init(CompanyFace(signIn)) }
  init(of door: ModelDoor) { self.init(CompanyFace(door)) }

  private init(_ face: CompanyFace) { self.init(.letter(face.letter, face.colour)) }
}
