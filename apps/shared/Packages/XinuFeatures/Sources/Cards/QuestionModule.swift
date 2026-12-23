import SwiftUI
import XinuCards
import XinuProtocol

/// The answer is `{option}` for an option and `{text}` for the owner's own words.
public enum QuestionModule: CardModule {
  public static let kind = CardKind.question

  public static func model(_ card: CardRecord) throws -> QuestionCard {
    guard case .question(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: QuestionCard, _ status: CardStatus) -> [CardAction] {
    let options = (model.options ?? []).enumerated().map { index, option in
      CardAction(
        id: "choice.\(index)", title: "\(option)", style: .choice,
        effect: .answer(CardAnswerBody(.object(["option": .string(option)]))))
    }
    guard model.allowFreeText, !options.isEmpty, status.state == .open else { return options }
    let own = CardAction(
      id: "own", title: "Something else…", style: .choice,
      effect: .open(surface: Stage.cardSurface, [:]))
    return options + [own]
  }

  public static func row(_ model: QuestionCard, _ context: CardContext) -> some View {
    QuestionView(question: model, context: context, hasField: (model.options ?? []).isEmpty)
  }

  public static func detail(_ model: QuestionCard, _ context: CardContext) -> some View {
    QuestionView(question: model, context: context, hasField: true)
  }
}

private struct QuestionView: View {
  let question: QuestionCard
  let context: CardContext
  /// Beside options the field waits on the full screen, so that a tap on an option stays the first thing.
  let hasField: Bool
  @State private var words = ""

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      MarkdownView(question.prompt).font(.body.weight(.medium))
      if hasField, question.allowFreeText, context.isOpen {
        HStack(alignment: .bottom, spacing: Space.s) {
          TextField("Your answer", text: $words, axis: .vertical).lineLimit(1...5)
            .textFieldStyle(.plain)
            .padding(Space.m)
            .background(Tint.well, in: .rect(cornerRadius: Corner.small))
            .accessibilityIdentifier("question.text")
          Button("Answer", systemImage: "arrow.up.circle.fill", action: answer)
            .labelStyle(.iconOnly).font(.title).buttonStyle(.plain)
            .foregroundStyle(trimmed.isEmpty ? Color.secondary : Tint.accent)
            .frame(minWidth: Size.touch, minHeight: Size.touch)
            .disabled(trimmed.isEmpty)
            .accessibilityIdentifier("question.answer")
        }
      }
    }
  }

  private var trimmed: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

  private func answer() {
    context.perform(.answer(CardAnswerBody(.object(["text": .string(trimmed)]))))
  }
}
