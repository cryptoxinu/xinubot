#if DEBUG
  import Foundation
  import XinuProtocol

  /// Calls to a business at each step. The numbers are among those that are kept free for stories.
  extension Samples {
    static let callId: ActionId = "act_01JZ0000000000000000000097"

    public func callSheet(_ change: (inout CallSheet) -> Void = { _ in }) -> CallSheet {
      var sheet = CallSheet(
        actionId: Self.callId, service: CallService(accountId: "acc_phone", generation: 1),
        business: "Harbour Kitchen", number: "+13125550142", about: .table,
        facts: CallFacts(page: "https://harbour.example/contact", calledSidePays: false),
        callback: CallBack(number: "+13125550199", provedAt: at(minutes: -30)),
        opening:
          "Hi, I'd like a table for four on Friday at 19:00. The name is Mara Quill, my number is (312) 555-0199. I'm taking notes while we talk.",
        asks: "A table for four on Friday at 19:00",
        tells: ["The name for the table is Quill"], mayAgree: ["Any time from 18:30 to 20:00"],
        hours: CallHours(
          zone: "America/Chicago",
          open: [CallOpenTime(days: [1, 2, 3, 4, 5], from: "11:00", to: "22:00")],
          said: "Open Monday to Friday, 11 am to 10 pm"),
        mostSeconds: 300, mostMicro: 1_234_000, until: at(minutes: 90))
      change(&sheet)
      return sheet
    }

    public func call(
      _ step: CallStep = .sheet, _ change: (inout CallCard) -> Void = { _ in }
    ) -> CardRecord.Body {
      let sheet = callSheet()
      var card = CallCard(
        callId: Self.callId, step: step, business: sheet.business, number: sheet.number,
        site: "harbour.example", asks: sheet.asks,
        ordered: "Book us a table for Friday, call them if you have to",
        sheet: [.number, .code].contains(step) ? nil : sheet,
        lookUps: CallLookUps(count: 1, micro: 8_000))
      change(&card)
      return .call(card)
    }

    /// Ready to be signed, with this on its sheet.
    public func callToSign(_ change: (inout CallSheet) -> Void = { _ in }) -> CardRecord.Body {
      let sheet = callSheet(change)
      return call {
        $0.sheet = sheet
        ($0.business, $0.number, $0.asks) = (sheet.business, sheet.number, sheet.asks)
      }
    }

    /// Every step and end, texts that try something, and a sheet for another number than the card says.
    public var calls: [CardRecord.Body] {
      let (long, trick) = (Self.longText, Self.trickText)
      let ends: [CallOutcome] = [
        .busy, .noAnswer, .failed, .notCalled, .closed, .unknown("unknown"),
      ]
      let failed = ends.map { end in
        call(.over) {
          ($0.outcome, $0.said, $0.costMicro) = (end, long, 0)
          $0.again = end == .closed ? nil : true
        }
      }
      let open = [
        callToSign(), call(.number), call(.code) { $0.callback = "+13125550199" },
        call { $0.number = "+13125550143" },
        callToSign {
          ($0.business, $0.asks) = (trick, long)
          ($0.tells, $0.mayAgree) = ([trick, long], [])
        },
        call { $0.changes = ["It may cost up to $2.10 now. It was $1.24.", trick, long] },
        call(.number) { $0.problem = "The code could not be sent. " + trick }, call(.checking),
        call(.calling), call(.unknown("hologram")),
      ]
      let answered = [
        call(.over) {
          ($0.outcome, $0.said) = (.done, "They have a table at 19:30.")
          ($0.seconds, $0.costMicro) = (95, 412_000)
        }, call(.over) { ($0.outcome, $0.said, $0.stopped) = (.done, trick, true) },
      ]
      return open + failed + answered
    }
  }
#endif
