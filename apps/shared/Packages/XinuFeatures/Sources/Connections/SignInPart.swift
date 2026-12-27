import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// The one tap that repairs a connection, on the card that says it is lost. It works on every device of the owner,
/// because the page of the service opens there and not on the Mac of the bots.
enum SignInPart: CardPart {
  static let id = "connections.sign_in"
  static let kind = CardKind.signIn

  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] {
    guard case .signIn(let body) = card.body else { return [] }
    if body.of == .site { return SiteAsk(card.id, body).map(SiteRow.actions) ?? [] }
    guard body.name != nil else { return [] }
    return [
      CardAction(
        id: "sign_in", title: ConnectionWords.repair(body.reason), style: .main,
        effect: .open(
          surface: ConnectionsSurface.id, ConnectionsSurface.repairing(body.accountId)))
    ]
  }
}
