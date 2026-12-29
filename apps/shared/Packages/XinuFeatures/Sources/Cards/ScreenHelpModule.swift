import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// A bot is stuck on its computer and asks the owner to do the next step there. The answer is what they do there, so the
/// card itself takes none.
public enum ScreenHelpModule: CardModule {
  public static let kind = CardKind.screenHelp

  public static func model(_ card: CardRecord) throws -> ScreenHelpCard {
    guard case .screenHelp(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: ScreenHelpCard, _ status: CardStatus) -> [CardAction] {
    guard status.state == .open else { return [] }
    return [
      CardAction(
        id: "open", title: model.computer.hasPrefix("cmp_mac_") ? "Take over" : "Open the computer",
        symbol: "display", style: .main,
        effect: .open(
          surface: ComputerSurface.id, ComputerSurface.parameters(model.computer, at: model.at)))
    ]
  }

  public static func row(_ model: ScreenHelpCard, _ context: CardContext) -> some View {
    TileRow(
      "display", title: Text("Help is needed on the computer"),
      line: Text(verbatim: model.question).exactly())
  }

  public static func detail(_ model: ScreenHelpCard, _ context: CardContext) -> some View {
    row(model, context)
  }
}
