import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The codes that a site sends for a sign-in, read where the owner has signed that they may be (R-492).
enum CodeWords {
  static let when = "Only while a sign-in there waits for a code"
  static let what = "The code, and nothing else of the message"

  static func title(_ site: String?) -> String {
    site.map { "Read sign-in codes for \($0)" } ?? "Read the sign-in codes of one site"
  }
  static func fields(_ source: OwnerCodeSource) -> [(String, String?)] {
    [("Sent by", source.sender), ("When", when), ("What is read", what)]
  }
  /// On the page of the mailbox.
  static func line(_ codes: CodesFor) -> String {
    "Reads sign-in codes for \(codes.site), sent by \(codes.sender)."
  }

  /// Its button signs, and nothing else gives it.
  static func action(_ codes: NoticeCodes) -> CardAction {
    CardAction(
      id: NoticeAction.readCodes.rawValue, title: "Read codes for \(codes.site)", style: .main,
      effect: .sign(
        .owner(
          .codeSource(
            OwnerCodeSource(
              expiresAt: 0, epoch: 0, deviceId: "", nonce: "", account: codes.account,
              source: codes.source, sender: codes.sender)))))
  }
}

/// The sites whose codes come from this mailbox or these chats. "Stop" needs no signature.
struct CodeRows: View {
  let flow: ConnectionFlow
  let codes: [CodesFor]

  var body: some View {
    VStack(spacing: 0) {
      ForEach(codes, id: \.account) { one in
        Hairline()
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
          Text(verbatim: CodeWords.line(one)).exactly().font(Letters.second)
            .foregroundStyle(Tint.text2).frame(maxWidth: .infinity, alignment: .leading)
          WordButton("Stop", id: "codes.stop.\(one.account)") {
            Task { await flow.stopCodes(for: one.account) }
          }
        }
        .padding(.vertical, Space.ten)
      }
    }
  }
}
