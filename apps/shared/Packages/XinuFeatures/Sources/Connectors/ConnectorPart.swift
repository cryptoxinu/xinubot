import Foundation
import XinuCards
import XinuProtocol

/// On the card that says something of a connector: the way to it. The code of the card names the connector.
enum ConnectorPart: CardPart {
  static let id = "connectors.news"
  static let kind = CardKind.notice

  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] {
    guard case .notice(let body) = card.body, let news = News(body.code) else { return [] }
    return [
      CardAction(
        id: "connector", title: news.act, style: .main,
        effect: .open(surface: ConnectionsSurface.id, ["thing": "mcp:\(news.server)"]))
    ]
  }

  private struct News {
    let act: LocalizedStringResource
    let server: String

    init?(_ code: String) {
      let parts = code.split(separator: ".", maxSplits: 1).map(String.init)
      guard parts.count == 2 else { return nil }
      switch parts[0] {
      case "connector_changed": act = "Look at its tools"
      case "connector_stopped", "connector_files_changed", "connector_restless": act = "Open it"
      default: return nil
      }
      server = parts[1]
    }
  }
}
