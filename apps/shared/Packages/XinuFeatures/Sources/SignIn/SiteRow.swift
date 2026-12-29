import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The card of a page that waits for the owner: whose page it is, and the three ways on.
struct SiteRow: View {
  let site: SitePage
  let reason: String

  var body: some View {
    let host = SiteAddress(site.address)?.shown ?? site.address
    HStack(alignment: .top, spacing: Space.m) {
      VaultFace(service: host)
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(address: host).font(Letters.message.medium).foregroundStyle(Tint.ink)
        if site.label != host {
          Text(address: MarkedText.attributed(site.label)).font(Letters.second)
            .foregroundStyle(Tint.ink)
        }
        Text(verbatim: SiteWords.card(reason)).exactly().font(Letters.second)
          .foregroundStyle(Tint.text2)
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityElement(children: .combine)
  }
}

extension SiteAsk {
  /// The three ways on that the card offers.
  var actions: [CardAction] {
    // Only the owner knows whose account it is when the site shows no name.
    var confirms = self
    confirms.isDone = true
    let done: ActionEffect =
      site.asksSame == true ? confirms.sheet : .answer(CardAnswerBody(action: "done"))
    return [
      CardAction(id: "sign_in", title: "Sign in", style: .main, effect: sheet),
      CardAction(id: "site.page", title: "Sign in on the page", effect: page),
      CardAction(id: "site.done", title: "Done", effect: done),
    ]
  }
}
