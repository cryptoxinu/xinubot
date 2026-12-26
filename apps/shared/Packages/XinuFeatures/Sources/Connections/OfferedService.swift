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
      if case .service = flow.page, flow.service == nil {
        ComingRows("Loading your connections")
      } else {
        ConnectionSheet(flow: flow)
      }
    }
    .task {
      await flow.model.load()
      flow.missed()
      await flow.model.follow()
    }
  }
}

extension ConnectionFlow {
  /// The service of the card is not in the list, or the list did not come: that is said, and nothing else is shown.
  func missed() {
    guard case .service = page, service == nil else { return }
    show(.said(model.problem ?? ConnectionWords.notOffered))
  }
}
