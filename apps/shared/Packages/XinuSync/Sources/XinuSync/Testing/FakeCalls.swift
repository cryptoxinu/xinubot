#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  /// What the fake daemon has of the telephone. It answers as `daemon/src/calls` does, and nobody is called.
  public struct FakePhone: Sendable {
    /// Without a service, as on a new Mac.
    public var view = CallsView(
      canCall: false, canAnswer: false, keepsText: false, takes: .app, opening: .plain,
      voice: .gemini, lines: [], voices: [], answers: false, calendars: [], spentMicro: 0)
    public var texts: [ActionId: CallText] = [:]
    /// The next app that asks to speak is refused with these words.
    public var refuses: String?
    /// What the owner asked for in calls that went on.
    public internal(set) var asked: [CallAnswer] = []
    /// It takes what is asked in a call, and nothing comes of it.
    public var isSlow = false
    /// All that the apps sent on their lines of sound, but for the beats.
    public internal(set) var heard: [CallSoundAsk] = []
    var ears: [UUID: Ear] = [:]

    struct Ear {
      let call: ActionId
      let socket: FakeSocket
      var speaks = false
    }

    public init() {}

    /// So many apps hear a call now.
    public var listeners: Int { ears.values.count { !$0.socket.isClosed } }
    /// An app of the owner speaks in one.
    public var speaks: Bool { ears.values.contains { $0.speaks && !$0.socket.isClosed } }
  }

  extension FakeDaemon {
    /// Takes the signature for the sheet on the card and for no other, once. Nobody is called.
    func signCall(_ id: ActionId, _ fields: JSONObject, _ device: DeviceId) throws -> Data {
      guard case .call(let signed) = try owner(fields, [.call], device),
        signed.sheet.actionId == id
      else { throw refusal(.approvalMismatch) }
      for card in cards where card.state == .open {
        guard case .call(var call) = card.body, call.callId == id else { continue }
        guard call.step == .sheet else { throw refusal(.conflict) }
        guard call.sheet == signed.sheet else { throw refusal(.approvalMismatch) }
        call.step = .checking
        update(card.id) { [call] in $0.body = .call(call) }
        return try json(JSONObject())
      }
      throw refusal(.notFound)
    }

    /// What the owner does in a call that goes on. False: this card is no such call.
    func inCall(_ card: CardRecord, _ answer: JSONValue?) throws -> Bool {
      guard case .call(var call) = card.body, call.step == .calling, call.live != nil, let answer
      else { return false }
      let asked = try read(CallAnswer.self, json(answer))
      phone.asked.append(asked)
      guard !phone.isSlow else { return true }
      switch asked {
      case .take:
        call.live?.owner = .called
        call.live?.by = .phone
      case .handBack:
        call.live?.owner = nil
        call.live?.by = nil
      default: return true
      }
      update(card.id) { [call] in $0.body = .call(call) }
      return true
    }

    // MARK: The page of the calls

    static func isOfPhone(_ method: String, _ words: [String]) -> Bool {
      words.first == "calls" && !(method == "POST" && words.last == "sign")
    }

    func answerPhone(
      _ method: String, _ words: [String], _ body: Data, _ device: DeviceId, after: Int
    ) throws -> Data {
      if method == "GET", words.count == 1 { return try json(phone.view) }
      if method == "GET", words.count == 3, words[2] == "text" {
        guard var text = phone.texts[words[1]] else { throw refusal(.notFound) }
        text.lines.removeAll { $0.rev <= after }
        return try json(text)
      }
      switch words.dropFirst().joined(separator: "/") {
      case "choice":
        let choice = try read(CallsChoice.self, body)
        if let keep = choice.keepText { phone.view.keepsText = keep }
        if let takes = choice.takes {
          phone.view.takes = CallsView.Takes(rawValue: takes.rawValue)
        }
        if let opening = choice.opening {
          phone.view.opening = CallsView.Opening(rawValue: opening.rawValue)
        }
        if let voice = choice.voice { phone.view.voice = voice }
      case "number":
        let said = try read(CallsNumber.self, body)
        if let number = said.number {
          (phone.view.name, phone.view.asked) = (said.name, number)
        } else {
          guard said.code == Self.phoneCode else { throw refusal(.invalidArgument) }
          (phone.view.number, phone.view.asked) = (phone.view.asked, nil)
        }
      case "line/offer":
        let wish = try read(PhoneLineWish.self, body)
        let sheet = PhoneLineSheet(
          service: CallService(accountId: wish.accountId, generation: 1), provider: .telnyx,
          number: wish.number,
          opening:
            "Hi, … The name is \(phone.view.name ?? "…"), my number is …. I'm taking notes while we talk.",
          rules: Self.phoneRules, monthMicro: wish.monthMicro)
        return try json(PhoneLineOffer(sheet: sheet))
      case "line":
        guard
          case .phoneLine(let signed) = try owner(
            read(JSONObject.self, body), [.phoneLine], device)
        else { throw refusal(.approvalMismatch) }
        phone.view.line = PhoneLineView(sheet: signed.sheet, state: .on)
        phone.view.canCall = true
      case "line/off":
        phone.view.line?.state = .off
        (phone.view.canCall, phone.view.answers) = (false, false)
      case "answering/offer":
        guard let number = phone.view.number, let line = phone.view.line else {
          throw refusal(.conflict)
        }
        let wish = try read(AnsweringWish.self, body)
        let name = phone.view.name ?? ""
        let sheet = AnsweringSheet(
          service: line.sheet.service, name: name,
          greeting: "Hi, \(name)'s phone, how can I help? I'm taking notes while we talk.",
          callback: CallBack(number: number, provedAt: now().millis),
          appointments: wish.appointments, mostSeconds: wish.minutes * 60, mostMicro: 900_000,
          monthMicro: wish.monthMicro)
        return try json(AnsweringOffer(sheet: sheet))
      case "answering":
        guard
          case .answering(let signed) = try owner(
            read(JSONObject.self, body), [.answering], device)
        else { throw refusal(.approvalMismatch) }
        (phone.view.sheet, phone.view.answers) = (signed.sheet, true)
      case "answering/off": phone.view.answers = false
      default: throw refusal(.notFound)
      }
      return try json(phone.view)
    }
    public static let phoneCode = "482913"
    public static let phoneRules =
      "This service wants a call to say at once that a machine is speaking. With an opening that does not, it can close the account and take the number back."

    // MARK: A call that runs

    /// One more line, or a line that has changed, as the daemon tells it on the stream. At the end it tells all of the text
    /// from its beginning, and keeps it only where the owner wants that. `isLost`: this device was away.
    public func says(
      _ line: CallLine, in call: ActionId, over: Bool = false, isLost: Bool = false
    ) {
      var text =
        phone.texts[call]
        ?? CallText(callId: call, rev: 0, lines: [], isKept: false, isOver: false)
      let before = text.rev
      var line = line
      line.rev = before + 1
      text.rev = line.rev
      text.lines.removeAll { $0.n == line.n }
      text.lines.append(line)
      text.isOver = over
      let told = over ? text.lines : [line]
      if over, !text.isKept { text.lines = [] }
      phone.texts[call] = text
      guard !isLost else { return }
      say(
        LiveFrame(
          at: now().millis,
          payload: .callNow(
            CallNow(
              callId: call, before: over ? 0 : before, rev: line.rev, lines: told,
              over: over ? true : nil)))
      )
    }

    /// One piece of the sound, to every app that listens.
    public func sounds(_ data: Data) {
      for id in phone.ears.keys {
        tell(id, .sound(CallSoundHeard(bytes: data.count)))
        phone.ears[id]?.socket.push(data)
      }
    }

    /// The way of the sound is gone without a word, and nothing else is.
    public func cutSound() {
      for ear in phone.ears.values { ear.socket.end(TransportError.hostSilent) }
      phone.ears = [:]
    }

    public func endSound(_ reason: CallSoundClosed.Reason) {
      for id in phone.ears.keys { tell(id, .closed(CallSoundClosed(reason: reason))) }
      cutSound()
    }

    func hears(
      _ socket: FakeSocket, _ text: String, in call: ActionId, _ challenge: String, _ pub: String
    ) {
      guard phone.ears[socket.id] != nil else {
        guard let hello = try? read(StreamHello.self, Data(text.utf8)),
          isSigned(hello, challenge, pub)
        else { return socket.end(TransportError.closed(4401)) }
        phone.ears[socket.id] = FakePhone.Ear(call: call, socket: socket)
        return tell(socket.id, .hello(CallSoundHello(speaks: false)))
      }
      guard let ask = try? read(CallSoundAsk.self, Data(text.utf8)) else { return }
      if case .beat = ask { return tell(socket.id, .beat(CallSoundBeat())) }
      phone.heard.append(ask)
      switch ask {
      case .take:
        guard !phone.isSlow else { return }
        if let words = phone.refuses {
          phone.refuses = nil
          return tell(socket.id, .refused(CallSoundRefused(message: words)))
        }
        phone.ears[socket.id]?.speaks = true
        tell(socket.id, .owner(CallSoundOwner(speaks: true)))
      case .give:
        phone.ears[socket.id]?.speaks = false
        tell(socket.id, .owner(CallSoundOwner(speaks: false)))
      default: break
      }
    }

    private func tell(_ id: UUID, _ word: CallSoundTell) {
      guard let data = try? json(word) else { return }
      phone.ears[id]?.socket.push(String(decoding: data, as: UTF8.self))
    }
  }
#endif
