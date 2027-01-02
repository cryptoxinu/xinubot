import Look
import SwiftUI
import XinuCards

/// What the owner can say about the people of a draft: how they speak with one, and whether two addresses are one
/// person. The draft waits for neither.
struct DraftPeople: View {
  let model: DraftModule.Model
  let context: CardContext

  var body: some View {
    Group {
      if let twin = model.twin {
        TwinQuestion(twin: twin) { isOne in
          context.perform(.answer(isOne ? twin.answer : twin.apart))
        }
      }
      if let reader = model.reader {
        ReaderQuestion(reader: reader) { kind, scope in
          context.perform(.answer(reader.answer(kind, for: scope)))
        }
      }
    }
    .disabled(!context.isOpen)
  }
}

/// "How you speak with Mara: Customer", and a tap that says it better. The kinds stay away until the owner wants them.
struct ReaderQuestion: View {
  typealias Reader = DraftModule.Model.Reader

  private let reader: Reader
  private let pick: (String, Reader.Scope) -> Void
  @State private var isChoosing: Bool
  @State private var scope = Reader.Scope.person

  init(reader: Reader, isChoosing: Bool = false, pick: @escaping (String, Reader.Scope) -> Void) {
    self.reader = reader
    self.pick = pick
    _isChoosing = State(initialValue: isChoosing)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Hairline()
      if isChoosing {
        Text(exactly: "How do you speak with \(reader.who)?").font(Letters.message.medium)
          .accessibilityAddTraits(.isHeader)
        ThreePills(
          Reader.Scope.allCases.map(\.words),
          picked: Reader.Scope.allCases.firstIndex(of: scope) ?? 0, id: "draft.audience.scope"
        ) { scope = Reader.Scope.allCases[$0] }
        ChoiceList {
          ForEach(Array(reader.kinds.enumerated()), id: \.element.id) { index, kind in
            ChoiceRow(
              key: ChoiceRow.key(index), text: Text(verbatim: kind.title),
              state: kind.isTaken ? .picked : .open, id: "draft.audience.\(kind.slug)"
            ) {
              isChoosing = false
              pick(kind.slug, scope)
            }
          }
        }
      } else {
        VStack(alignment: .leading, spacing: 0) {
          Text(exactly: reader.line).font(Letters.second).foregroundStyle(Tint.text2)
            .fixedSize(horizontal: false, vertical: true)
          QuietAction(to: Text("Change this"), id: "draft.audience") { isChoosing = true }
            .frame(minHeight: Size.target)
        }
      }
    }
  }
}

extension DraftModule.Model.Reader {
  /// What code took for granted, or that it knows nothing.
  var line: LocalizedStringResource {
    guard let taken = kinds.first(where: \.isTaken) else {
      return "I do not know how you speak with \(who)."
    }
    return "How you speak with \(who): \(taken.title)."
  }
}

extension DraftModule.Model.Reader.Scope {
  var words: LocalizedStringKey {
    switch self {
    case .person: "From now on"
    case .thread: "Only here"
    }
  }
}

/// A new address with a known name. Only the owner can say that it is the same person, and nothing asks twice.
struct TwinQuestion: View {
  let twin: DraftModule.Model.Twin
  let answer: (Bool) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Hairline()
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(address: MarkedText.attributed(twin.question)).font(Letters.message.medium)
          .accessibilityAddTraits(.isHeader)
        Text("Until you say so, they stay two people.")
          .font(Letters.small).foregroundStyle(Tint.text2)
      }
      .fixedSize(horizontal: false, vertical: true)
      ViewThatFits(in: .horizontal) {
        HStack(spacing: Space.s) { pills }.fixedSize()
        // Beside each other the largest letters would break within the words.
        VStack(alignment: .leading, spacing: Space.s) { pills }
      }
    }
  }

  @ViewBuilder private var pills: some View {
    Pill("Same person", .pale, id: "draft.join") { answer(true) }
    Pill("Somebody else", .pale, id: "draft.apart") { answer(false) }
  }
}
