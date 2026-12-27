import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// A page of a site that waits for the owner to sign in: what the card says of it, and all that the sheet begins with.
struct SiteAsk: Equatable, Sendable {
  let card: CardId
  let account: AccountId
  let site: SitePage
  /// The owner has signed in on the page and says so. The sheet only asks whose account it is.
  var isDone = false

  init(card: CardId, account: AccountId, site: SitePage, isDone: Bool = false) {
    (self.card, self.account, self.site, self.isDone) = (card, account, site, isDone)
  }

  /// Nil for a card of anything else, and for each one from before there were sites.
  init?(_ card: CardId, _ body: SignInCard) {
    guard body.of == .site, let site = body.site else { return nil }
    self.init(card: card, account: body.accountId, site: site)
  }

  // MARK: As the parameters of a surface

  init?(_ parameters: [String: String]) {
    guard let card = parameters["card"], let account = parameters["account"],
      let address = parameters["address"], let computer = parameters["computer"],
      let tab = parameters["tab"], let until = parameters["until"].flatMap(Int.init)
    else { return nil }
    self.init(
      card: card, account: account,
      site: SitePage(
        label: parameters["label"] ?? "", address: address, computer: computer, tab: tab,
        until: until, asksSame: parameters["asksSame"].map { $0 == "yes" }),
      isDone: parameters["done"] == "yes")
  }

  var parameters: [String: String] {
    var all = [
      "card": card, "account": account, "label": site.label, "address": site.address,
      "computer": site.computer, "tab": site.tab, "until": String(site.until),
    ]
    if site.asksSame == true { all["asksSame"] = "yes" }
    if isDone { all["done"] = "yes" }
    return all
  }

  var sheet: ActionEffect { .open(surface: SiteSignInSurface.id, parameters) }

  /// The page itself, in the live view.
  var page: ActionEffect {
    .open(
      surface: ComputerSurface.id, ComputerSurface.parameters(site.computer, at: site.tab))
  }
  var name: String { SiteAddress(site.address)?.host ?? site.address }
}

/// The part of an address that says whose page it is.
struct SiteAddress: Equatable {
  /// As the address itself has it, so that no letter of another alphabet passes for one of a site that it imitates.
  let host: String
  let port: Int?
  /// Empty when it is the first page of the site.
  let path: String

  /// Nil for all that no login may go to.
  init?(_ address: String) {
    guard let parts = URLComponents(string: address), parts.scheme?.lowercased() == "https",
      parts.user == nil, parts.password == nil, let host = parts.encodedHost, !host.isEmpty
    else { return nil }
    self.host = host.lowercased()
    port = parts.port == 443 ? nil : parts.port
    path = parts.percentEncodedPath == "/" ? "" : parts.percentEncodedPath
  }

  /// The name of the site as the sheet shows it.
  var shown: String { port.map { "\(host):\($0)" } ?? host }
  func isSamePlace(as other: Self) -> Bool { host == other.host && port == other.port }
}

/// The sheet with which the owner signs a bot in at a site.
enum SiteSignInSurface: Surface {
  static let id = "site.sign_in"

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    Group {
      if let workspace = context.stage.host as? Workspace, let ask = SiteAsk(parameters) {
        SiteSignInSheet(SiteSignInFlow(ask, workspace: workspace, stage: context.stage))
      }
    }
  }
}
