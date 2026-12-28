import Look
import SwiftUI
import XinuCards
import XinuPlatform
import XinuProtocol
import XinuVerify

/// One call to a business (R-643). The card says how far it is and takes the number for the call back, and the call is
/// signed on the signing sheet alone.
public enum CallModule: CardModule {
  public static let kind = CardKind.call

  public struct Model: Sendable {
    let body: CallCard
    /// Nil while there is nothing to sign.
    let sheet: Result<VerifiedCall, VerifyError>?
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .call(let body) = card.body else { throw WrongBody() }
    let sheet: Result<VerifiedCall, VerifyError>? =
      body.step == .sheet ? Result { () throws(VerifyError) in try verify(call: card) } : nil
    return Model(body: body, sheet: sheet)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    let call = model.body
    let close = CardAction(
      id: "close", title: "Don’t call", effect: answer(.close(CallClose())), ends: true)
    let never = CardAction(
      id: "never", title: "Never call them again", effect: answer(.never(CallNever())),
      confirm: "Never call this number again? This stays for good.", ends: true)
    switch call.step {
    case .number, .code:
      let title: LocalizedStringResource =
        call.step == .number ? "Enter your number" : "Enter the code"
      return [
        CardAction(
          id: "enter", title: title, style: .main, effect: .open(surface: Stage.cardSurface, [:])),
        close,
      ]
    case .sheet:
      let other = CardAction(
        id: "other_number", title: "Use another number for the call back",
        effect: answer(.otherNumber(CallOtherNumber())))
      guard case .success(let sheet)? = model.sheet else { return [other, close] }
      return [
        CardAction(id: "review", title: "Read and sign", style: .main, effect: .sign(.call(sheet))),
        other, close,
      ]
    case .checking, .calling:
      let title: LocalizedStringResource =
        call.live?.needs == nil || call.live?.owner == .on ? "Follow the call" : "Speak with them"
      return [
        CardAction(id: "follow", title: title, style: .main, effect: CallSurface.open(call.callId)),
        CardAction(
          id: "hang_up", title: "Hang up", effect: answer(.hangUp(CallHangUp())), ends: true),
      ]
    case .over:
      let again = CardAction(
        id: "again", title: "Make a new sheet", style: .main, effect: answer(.again(CallAgain())))
      let done = CardAction(id: "done", title: "Done", effect: answer(.close(CallClose())))
      let read = CardAction(
        id: "read", title: "Read the call", effect: CallSurface.open(call.callId), afterAnswer: true
      )
      // Only a number that the bots have called can be stopped for good.
      let canStop = call.stopped != true && call.way != .in
      return (call.again == true ? [again] : []) + (call.hasText == true ? [read] : [])
        + (canStop ? [never] : []) + [done]
    case .unknown: return []
    }
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      CallHead(call: model.body)
      CallNotes(model: model, context: context)
    }
    .followsCall(context.card, stage: context.stage)
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      CallHead(call: model.body)
      CallNotes(model: model, context: context)
      if context.isOpen {
        switch model.body.step {
        case .number: CallNumberForm(context: context)
        case .code: CallCodeForm(call: model.body, context: context)
        default: EmptyView()
        }
      }
    }
  }

  static func answer(_ answer: CallAnswer) -> ActionEffect {
    .answer(CardAnswerBody(answer.json))
  }
}

extension CallAnswer {
  /// Every part of an answer is a text, so writing it cannot fail.
  var json: JSONValue {
    let data = try? JSONEncoder().encode(self)
    return data.flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) } ?? .null
  }
}

private struct CallHead: View {
  let call: CallCard

  var body: some View {
    TileRow(
      CallWords.symbol(call),
      title: Text(MarkedText.attributed(CallWords.question(call))).exactly(),
      line: Text(MarkedText.attributed(CallWords.line(call))).exactly())
  }
}

/// What there is to know beside the sheet.
private struct CallNotes: View {
  let model: CallModule.Model
  let context: CardContext

  private var call: CallCard { model.body }

  var body: some View {
    if let caller = call.caller {
      if let maybe = caller.maybe { FieldLine("Perhaps", CallWords.maybe(maybe)) }
      if let wants = caller.wants { FieldLine("They want", wants) }
    } else {
      FieldLine("It asks", call.asks)
      if call.step != .over { FieldLine("The number stands on", call.site) }
    }
    if let ordered = call.ordered { FieldLine("You said", ordered) }
    if let problem = call.problem {
      NoteLine(
        symbol: "exclamationmark.triangle", text: Text(MarkedText.attributed(problem)).exactly(),
        tint: Tint.danger)
    }
    if case .failure? = model.sheet {
      NoteLine(
        symbol: "exclamationmark.triangle",
        text: Text("This sheet does not hold what it says, so it cannot be signed."),
        tint: Tint.danger)
    }
    if let said = call.said, !said.isEmpty { FieldLine("What came of it", said) }
    if call.step == .over { CallAgreements(call: call) }
    CallPromises(call: call, canUndo: context.isOpen) { act in
      guard case .undo(let promise) = act else { return }
      context.perform(CallModule.answer(.undo(CallUndo(promise: promise))))
    }
    if let cost = CallWords.cost(call) { FieldLine("Time and price", cost) }
    if call.stopped == true {
      NoteLine(symbol: "phone.down", text: Text("This number is never called again."))
    }
  }
}

/// Who calls, and where the owner is reached. A code goes to that number before anything can be signed.
private struct CallNumberForm: View {
  let context: CardContext
  @State private var name = ""
  @State private var number = ""

  private var isWhole: Bool {
    !name.allSatisfy(\.isWhitespace) && number.count(where: \.isNumber) >= 10
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      TextField("Your name, as it is said at the start", text: $name).entryLook()
        .accessibilityIdentifier("call.name")
      TextField("Your phone number", text: $number).numberEntry().entryLook()
        .accessibilityIdentifier("call.number")
      NoteLine(
        symbol: "phone",
        text: Text("Whoever is called hears both. A code goes to this number to prove it is yours.")
      )
      Pill("Send me the code", size: .large, id: "call.send_code") {
        context.perform(
          CallModule.answer(.number(CallNumber(name: name, number: number))))
      }
      .disabled(!isWhole)
    }
  }
}

private struct CallCodeForm: View {
  let call: CallCard
  let context: CardContext
  @State private var code = ""

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if let number = call.callback { FieldLine("It went to", CallWords.number(number)) }
      TextField("The code", text: $code).numberEntry().entryLook()
        .accessibilityIdentifier("call.code")
      Pill("Go on", size: .large, id: "call.check_code") {
        context.perform(CallModule.answer(.code(CallCode(code: code))))
      }
      .disabled(code.allSatisfy(\.isWhitespace))
      WordButton("Use another number", id: "call.other_number") {
        context.perform(CallModule.answer(.otherNumber(CallOtherNumber())))
      }
    }
  }
}
