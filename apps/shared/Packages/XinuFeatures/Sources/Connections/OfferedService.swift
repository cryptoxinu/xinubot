import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The sheet of one service, opened by the card of a bot that offers to connect it (rule 58). Nothing begins before the
/// owner says for which space.
struct OfferedService: View {
  @State var flow: ConnectionFlow

  var body: some View {
    Group {
      if case .service = flow.page, flow.service == nil, flow.notThere == nil {
        ComingRows("Loading your connections")
      } else {
        ConnectionSheet(flow: flow)
      }
    }
    // A phone that a notice has woken may have no way to the Mac yet.
    .task(id: flow.model.host.link.isLive) { await flow.model.follow() }
  }
}

extension ConnectionFlow {
  /// The service or the connection of the card is not in the list, or the list did not come: that is said for as long as
  /// it is so. The page stays, and what it is about stands on it as soon as the list is there.
  var notThere: String? {
    let missing: String
    switch page {
    case .service where service == nil: missing = ConnectionWords.notOffered
    case .detail where row == nil: missing = ConnectionWords.notConnected
    default: return nil
    }
    return model.problem ?? (model.answer == nil ? nil : missing)
  }
}
