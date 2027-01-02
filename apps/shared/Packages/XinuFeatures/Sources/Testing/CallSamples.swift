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

    /// A call that goes on: they are asked whether another time suits.
    public func callOn(_ change: (inout CallLive) -> Void = { _ in }) -> CardRecord.Body {
      call(.calling) {
        var live = CallLive(since: at(minutes: -1))
        change(&live)
        ($0.live, $0.runId) = (live, Self.callRun)
        $0.agreed = [
          CallAgreed(what: "A table for four at 19:30", signed: "Any time from 18:30 to 20:00")
        ]
        $0.left = ["They ask whether a table outside is fine"]
      }
    }
    static let callRun: RunId = "run_01JZ0000000000000000000097"

    /// Both sides, a pause with music, words that were cut off, and some that are still being heard.
    public var callLines: [CallLine] {
      let all: [(CallLine.Who, String, CallLine.State)] = [
        (.them, "Harbour Kitchen, good evening.", .said), (.bot, callSheet().opening, .said),
        (.them, "One moment, I'll have a look.", .said),
        (.note, "There is music on the line", .said),
        (.them, "Seven is full. Would half past seven work?", .said),
        (.bot, "Yes, half past seven is", .cut), (.them, "And is a table outside", .hearing),
      ]
      return all.enumerated().map { index, line in
        CallLine(
          n: index + 1, rev: index + 1, who: line.0, text: line.1, state: line.2,
          at: at(minutes: -1) + index * 4_000)
      }
    }

    /// It went well, the text was kept, and one thing is left to the owner.
    public var callThatWent: CardRecord.Body {
      call(.over) {
        ($0.outcome, $0.said, $0.hasText) = (.done, "They have a table at 19:30, inside.", true)
        ($0.seconds, $0.costMicro) = (95, 112_000)
        $0.costs = CallCosts(lookUpMicro: 8_000, lineMicro: 34_000, voiceMicro: 70_000)
        $0.agreed = [
          CallAgreed(what: "A table for four at 19:30", signed: "Any time from 18:30 to 20:00")
        ]
        $0.left = ["They ask whether a table outside is fine"]
      }
    }

    /// Somebody called, and the bot answered.
    public func callToOwner(_ change: (inout CallCard) -> Void = { _ in }) -> CardRecord.Body {
      call(.over) {
        ($0.way, $0.business, $0.number, $0.site) = (.in, "Tamsin Vale", "+13125550167", "")
        ($0.sheet, $0.ordered, $0.outcome, $0.asks) = (nil, nil, .done, "A visit to the workshop")
        $0.caller = CallCaller(
          kind: .call, number: "+13125550167", maybe: "Tamsin Vale", name: "Tamsin Vale",
          wants: "A visit to the workshop")
        ($0.said, $0.seconds, $0.costMicro) = ("They come on Thursday.", 74, 91_000)
        $0.promises = [
          CallPromise(id: "p1", what: "A visit on Thursday at 14:00", state: .open),
          CallPromise(id: "p2", what: "You call back about the price", state: .undone),
        ]
        change(&$0)
      }
    }

    /// Every step and end, texts that try something, and a sheet for another number than the card says.
    public var calls: [CardRecord.Body] {
      let (long, trick) = (Self.longText, Self.trickText)
      let ends: [CallOutcome] = [
        .cut, .voicemail, .busy, .noAnswer, .failed, .notCalled, .closed, .unknown("unknown"),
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
      let live = [
        callOn(), callOn { ($0.needs, $0.until) = (.who, at(minutes: 1)) }, callThatWent,
        callToOwner(),
        callToOwner {
          $0.caller?.kind = .spam
          ($0.promises, $0.number) = (nil, "")
          ($0.business, $0.said) = ("Unknown caller", "They wanted to sell something.")
        },
      ]
      return open + failed + answered + live
    }
  }
#endif

#if DEBUG
  /// The phone service and answering. The numbers are kept free for stories too.
  extension Samples {
    public static let phoneLine = PhoneLineSheet(
      service: CallService(accountId: "acc_phone", generation: 1), provider: .telnyx,
      number: "+13125550110",
      opening:
        "Hi, I'd like to book a table for two. The name is Mara Quill, my number is (312) 555-0199. I'm taking notes while we talk.",
      rules:
        "This service wants a call to say at once that a machine is speaking. With an opening that does not, it can close the account and take the number back.",
      monthMicro: 20_000_000)

    public static let answering = AnsweringSheet(
      service: phoneLine.service, name: "Mara Quill",
      greeting: "Hi, Mara Quill's phone, how can I help? I'm taking notes while we talk.",
      callback: CallBack(number: "+13125550199", provedAt: 0),
      appointments: AnsweringTimes(
        accountId: "acc_calendar", zone: "Europe/Lisbon",
        open: [CallOpenTime(days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00")], minutes: 30,
        mayMove: true),
      mostSeconds: 300, mostMicro: 850_000, monthMicro: 20_000_000)

    /// As on a new Mac with an account at the phone service and nothing signed yet.
    public static func callsView(_ change: (inout CallsView) -> Void = { _ in }) -> CallsView {
      var view = CallsView(
        canCall: false, canAnswer: false, keepsText: false, takes: .app, opening: .plain,
        voice: .gemini, lines: [PhoneLineAccount(accountId: "acc_phone", label: "Telnyx")],
        voices: [.gemini, .grok], answers: false,
        calendars: [CallCalendar(accountId: "acc_calendar", label: "Work calendar")], spentMicro: 0)
      change(&view)
      return view
    }

    /// Everything is signed, and a bot answers.
    public static var callsOn: CallsView {
      callsView {
        ($0.canCall, $0.canAnswer, $0.answers, $0.sheet) = (true, true, true, answering)
        $0.line = PhoneLineView(sheet: phoneLine, state: .on)
        ($0.name, $0.number, $0.spentMicro) = ("Mara Quill", "+13125550199", 3_120_000)
      }
    }
  }
#endif
