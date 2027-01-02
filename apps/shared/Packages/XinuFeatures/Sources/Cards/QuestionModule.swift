import Look
import SwiftUI
import XinuCards
import XinuCompat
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
  /// It outlives a lock and an end of the app.
  @State private var own: OwnAnswer

  init(question: QuestionCard, context: CardContext, hasField: Bool) {
    (self.question, self.context, self.hasField) = (question, context, hasField)
    _own = State(initialValue: OwnAnswer.of(context))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.card) {
      MarkdownView(question.prompt).lines(.talk).exactly()
        .padding(.bottom, Compat.isPhone ? 0 : -Space.hair)
      if let answer = question.answer {
        if let options = question.options, options.contains(answer) {
          ChoiceList {
            ForEach(Array(options.enumerated()), id: \.offset) { index, option in
              ChoiceRow(
                key: ChoiceRow.key(index), text: Text(verbatim: option).exactly(),
                state: option == answer ? .picked : .passedOver, id: "answered.\(index)"
              ) {}
              .allowsHitTesting(false)
              .accessibilityRemoveTraits(.isButton).accessibilityAddTraits(.words)
            }
          }
        } else if let ranges = question.answerRanges, ranges.contains(where: { $0.kind == .vault })
        {
          SavedAnswer(answer: answer, ranges: ranges, context: context)
        } else {
          FieldLine("Your answer", answer)
        }
      } else if let words = Words.heldAnswer(context.card, context.status) {
        Abreast(alignment: .firstTextBaseline, spacing: Space.card) {
          Text("Your answer").foregroundStyle(Tint.text2).layoutPriority(1)
          Text(MarkedText.attributed(words)).exactly().foregroundStyle(Tint.ink)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(Letters.act)
        .padding(.vertical, Compat.isPhone ? Corner.tile : Space.ten)
        .accessibilityElement(children: .combine)
        .privacySensitive()
      }
      if hasField, question.allowFreeText, context.isOpen {
        HStack(alignment: .bottom, spacing: Space.s) {
          TextField("Your answer", text: $own.words, axis: .vertical).lineLimit(1...5)
            .entryLook()
            .accessibilityIdentifier("question.text")
          Button(action: answer) {
            ComposerButton(.send, isReady: !trimmed.isEmpty).accessibilityLabel("Answer")
          }
          .buttonStyle(.plain)
          .disabled(trimmed.isEmpty)
          .accessibilityIdentifier("question.answer")
        }
        .task { await own.read() }
      }
    }
  }

  private var trimmed: String { own.words.trimmingCharacters(in: .whitespacesAndNewlines) }

  private func answer() {
    context.perform(.answer(CardAnswerBody(.object(["text": .string(trimmed)]))))
  }
}
