import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// What another program needs to start the work that was just allowed. It is told once.
struct HookKeyPage: View {
  let keys: [HookKey]

  var body: some View {
    SheetQuestion(question: "Now tell the other program")
    Text(
      "It starts this work when it calls the address and signs with the key. The key is shown only here. If it is lost, make a new one."
    )
    .font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.xs)
    ForEach(keys, id: \.hook) { key in
      Facts {
        SignedFact("Address", key.address)
        FactRow(Text("Key")) {
          VStack(alignment: .leading, spacing: Space.s) {
            Text(verbatim: key.key).exactly().font(Letters.codeSmall).textSelection(.enabled)
            WordButton("Copy", .ink, id: "hook.copy") { Compat.copy(key.key) }
          }
        }
        ForEach(HookKeyWords.headers(key), id: \.name) { SignedFact($0.name, $0.says) }
      }
      .padding(.top, Space.l)
      QuietAction(to: Text("Copy all of it"), id: "hook.copy_all") {
        Compat.copy(HookKeyWords.all(key))
      }
      .frame(minHeight: Size.touch)
    }
    .privacySensitive()
  }
}

enum HookKeyWords {
  static let later =
    "This counts, but a key for the other program could not be made. You get it the next time you allow work that another program starts."

  /// In the order in which the Mac names them: the time, the delivery and the signature.
  private static let says = [
    "The time now, in seconds since 1970",
    "A new name for each call, such as a number",
    "v1= and the hex HMAC-SHA256 of time.delivery.body",
  ]

  static func headers(_ key: HookKey) -> [(name: String, says: String)] {
    zip(key.headers, says).map { (name: $0, says: $1) }
  }

  /// For the settings of the other program, or for whoever writes it.
  static func all(_ key: HookKey) -> String {
    let lines = ["POST \(key.address)", "Key: \(key.key)"]
    return (lines + headers(key).map { "\($0.name): \($0.says)" }).joined(separator: "\n")
  }

  /// Whether what is signed lets another program start work.
  static func speaks(of body: OwnerBody, change: String?) -> Bool {
    if case .automation(let automation) = body { return automation.purpose == .enable }
    if case .proposal = body { return change?.contains("\"webhook\"") == true }
    return false
  }
}
