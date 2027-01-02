import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// Which model answers, asked for in a talk: "use the strong one for this". Nothing holds before the tap.
public enum PickerModule: CardModule {
  public static let kind = CardKind.modelPicker

  public static func model(_ card: CardRecord) throws -> ModelPickerCard {
    guard case .modelPicker(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: ModelPickerCard, _ status: CardStatus) -> [CardAction] {
    // It holds for every bot, so its lines were shown and only the yes is missing.
    if model.change != nil {
      return [action("everyone", "Yes, for everyone", .main, "change_for_everyone")]
    }
    var all: [CardAction] = []
    if model.actions.contains(.automatic) {
      all.append(action("automatic", "Leave it to Automatic", .choice, "automatic"))
    }
    guard model.actions.contains(.set) else { return all }
    all += model.options.enumerated().filter { $0.element.ref != model.wish }.map { index, option in
      action("model.\(index)", "\(option.label)", .choice, "set", option.ref)
    }
    if let wish = model.options.first(where: { $0.ref == model.wish }) {
      all.append(action("wish", "Use \(wish.label)", .main, "set", wish.ref))
      if model.actions.contains(.changeForEveryone) {
        all.append(action("everyone", "For everyone", .plain, "change_for_everyone", wish.ref))
      }
    }
    return all
  }

  private static func action(
    _ id: String, _ title: LocalizedStringResource, _ style: ActionStyle, _ name: String,
    _ ref: ModelRef? = nil
  ) -> CardAction {
    let fields: JSONObject = ref.map { ["ref": $0.json] } ?? [:]
    return CardAction(
      id: id, title: title, style: style, effect: .answer(CardAnswerBody(action: name, fields)))
  }

  public static func row(_ model: ModelPickerCard, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      CardHead(
        Text(MarkedText.attributed(model.title)).exactly(),
        line: Text(MarkedText.attributed(model.current)).exactly())
      ForEach(Array((model.change?.lines ?? []).enumerated()), id: \.offset) { _, line in
        Text(MarkedText.attributed(line)).exactly().font(Letters.second)
          .foregroundStyle(Tint.ink)
      }
    }
  }

  public static func detail(_ model: ModelPickerCard, _ context: CardContext) -> some View {
    row(model, context)
  }
}
