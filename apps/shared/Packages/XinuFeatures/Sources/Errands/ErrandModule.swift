import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// A form on a site that a bot fills in (R-616). The card says how far it is, the full screen takes what is missing, and
/// the lines are signed on the signing sheet alone.
public enum ErrandModule: CardModule {
  public static let kind = CardKind.errand

  public struct Model: Sendable {
    let body: ErrandCard
    /// Nil while there is nothing to sign.
    let sheet: Result<VerifiedErrand, VerifyError>?
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .errand(let body) = card.body else { throw WrongBody() }
    let sheet: Result<VerifiedErrand, VerifyError>? =
      body.offer == nil
      ? nil : Result { () throws(VerifyError) in try verify(errand: card) }
    return Model(body: body, sheet: sheet)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    let body = model.body
    let close = CardAction(
      id: "close", title: "Close the form", effect: answer(.close(ErrandClose())),
      confirm: "Close this form? Nothing more is typed or sent.")
    switch body.step {
    case .proposed:
      return [
        CardAction(
          id: "start", title: "Open the form", style: .main, effect: answer(.start(ErrandStart()))),
        CardAction(id: "close", title: "Not now", effect: answer(.close(ErrandClose()))),
      ]
    case .sheet, .more:
      let fill = CardAction(
        id: "fill", title: body.offer == nil ? "Fill in what is missing" : "Change a line",
        style: body.offer == nil ? .main : .plain,
        effect: .open(surface: Stage.cardSurface, [:]))
      guard case .success(let sheet)? = model.sheet else { return [fill, close] }
      return [
        CardAction(
          id: "review", title: "Read and sign", style: .main, effect: .sign(.errand(sheet))), fill,
        close,
      ]
    case .class:
      guard let unclear = body.unclear else { return [close] }
      return [
        CardAction(
          id: "goes_on", title: "It leads to the next page", style: .choice,
          effect: answer(.class(ErrandClass(ref: unclear.ref, is: .goesOn)))),
        CardAction(
          id: "sends", title: "It sends the form", style: .choice,
          effect: answer(.class(ErrandClass(ref: unclear.ref, is: .sends)))),
        CardAction(
          id: "close", title: "Close the form", style: .choice, effect: close.effect,
          confirm: close.confirm),
      ]
    case .handedOver, .view, .puzzle, .signIn:
      return [
        CardAction(id: "address", title: "Copy the address", effect: .copy(body.address)), close,
      ]
    case .working, .preview, .refused, .interrupted: return [close]
    // Only the owner can look at the site or in their mail, and what they say is signed.
    case .unconfirmed:
      guard let action = body.actionId else { return [] }
      return [
        AfterSend.settle(action, .confirmed, "It arrived"),
        AfterSend.settle(action, .failed, "It did not arrive"),
      ]
    case .accepted, .closed, .unknown: return []
    }
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      ErrandHead(errand: model.body)
      ErrandNotes(model: model, now: context.status.now)
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      ErrandHead(errand: model.body)
      ErrandNotes(model: model, now: context.status.now)
      if [.sheet, .more].contains(model.body.step), context.isOpen {
        ErrandForm(errand: model.body, context: context)
      } else if let record = model.body.record {
        ErrandLines(lines: record.lines)
      }
    }
  }

  static func answer(_ answer: ErrandAnswer) -> ActionEffect {
    .answer(CardAnswerBody(answer.json))
  }
}

extension ErrandAnswer {
  /// Every part of an answer is a text, a number or a switch, so writing it cannot fail.
  var json: JSONValue {
    let data = try? JSONEncoder().encode(self)
    return data.flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) } ?? .null
  }
}

private struct ErrandHead: View {
  let errand: ErrandCard

  var body: some View {
    TileRow(
      ErrandWords.symbol(errand.step), title: Text(verbatim: ErrandWords.question(errand)),
      line: Text(MarkedText.attributed("\(errand.purpose) · \(ErrandWords.site(errand.site))"))
        .exactly())
  }
}

/// What there is to know beside the lines.
private struct ErrandNotes: View {
  let model: ErrandModule.Model
  let now: Date

  private var errand: ErrandCard { model.body }

  var body: some View {
    if errand.step == .proposed, let by = errand.proposedBy {
      NoteLine(
        symbol: "text.bubble",
        text: Text("Asked for by \(Text(MarkedText.attributed(by)).exactly())"))
    }
    ForEach(errand.earlier, id: \.errandId) {
      NoteLine(symbol: "clock", text: Text(verbatim: ErrandWords.earlier($0, now: now)))
    }
    if case .failure? = model.sheet {
      NoteLine(
        symbol: "exclamationmark.triangle",
        text: Text("This sheet does not hold what it says, so it cannot be signed."),
        tint: Tint.danger)
    }
    if errand.step == .class, let unclear = errand.unclear {
      FieldLine("The button", unclear.label)
      NoteLine(symbol: "questionmark", text: Text(MarkedText.attributed(unclear.why)).exactly())
    }
    if let done = ErrandWords.done(errand.releases) {
      NoteLine(symbol: "arrow.up.right", text: Text(verbatim: done))
    }
    if let unsure = ErrandWords.unsure(errand.releases) {
      NoteLine(symbol: "exclamationmark.triangle", text: Text(verbatim: unsure))
    }
    if let said = errand.said, !said.isEmpty { FieldLine("The site said", said) }
    if let reference = errand.reference { FieldLine("Reference", reference) }
  }
}
