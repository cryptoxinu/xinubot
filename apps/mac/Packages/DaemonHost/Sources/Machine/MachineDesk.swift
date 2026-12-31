import Foundation
import HelperCore
import LinkCore
import MacCore
import XinuProtocol

/// The view of the bot's Mac and its one folder, between the daemon and `xinu-vm` (L60, rules 26 to 28, 30 and 32). What only
/// a program inside the guest can say or do is `unsupported` until the guest's helper answers there.
extension MachineKeeper {
  /// Less than the ten seconds of the daemon's call, so that it hears why.
  static let deskPatience: Double = 9
  /// The daemon waits five minutes for a file. After this one more answer may take its nine seconds, and the daemon still hears
  /// how it ended.
  static let filePatience = (4 * 60 + 45) * 1000

  /// What `vm` offers besides the life of the guest.
  func atDesk(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .vmSubscribe, .vmWant:
      let p = try fromJSON(VmLook.self, params)
      let want = ScreenLook(number: p.look, maxEdge: p.maxEdge, fps: p.fps, kbps: p.kbps)
      try await look(want, p.attempt)
    case .vmKeyframe:
      let p = try fromJSON(VmLookId.self, params)
      try await ask(.again(look: p.look), p.attempt)
    case .vmClose:
      let p = try fromJSON(VmLookId.self, params)
      desk.looks[p.look] = nil
      try await ask(.hide(look: p.look), p.attempt)
    case .vmFreeze:
      let p = try fromJSON(VmFreezeParams.self, params)
      try await ask(.freeze(gen: p.gen, isFrozen: p.frozen), p.attempt)
    case .vmInput:
      let p = try fromJSON(VmInputParams.self, params)
      try await ask(.touch(try Touch(p.event)), p.attempt)
    case .vmReleaseAll:
      try await ask(.releaseAll, try fromJSON(VmAttempt.self, params).attempt)
    case .vmLookCheck:
      return try jsonValue(try await left(try fromJSON(VmAttempt.self, params).attempt))
    case .vmCloseOwnerItems:
      try await ask(.inside(.closeOwnerItems), try fromJSON(VmAttempt.self, params).attempt)
    case .vmNote:
      let attempt = try fromJSON(VmAttempt.self, params).attempt
      guard case .apps(let before, let after) = try await ask(.inside(.note), attempt) else {
        throw Self.strange
      }
      return try jsonValue(VmApps(before: before, after: after))
    case .vmFileList:
      let attempt = try fromJSON(VmAttempt.self, params).attempt
      guard case .files(let all) = try await ask(.inside(.files), attempt) else {
        throw Self.strange
      }
      return try jsonValue(VmFiles(entries: all.map(VmFileEntry.init)))
    case .vmFileGet:
      let p = try fromJSON(VmFileGetParams.self, params)
      let hand = try HandFile(new: p.hand, in: parts.data)
      return try jsonValue(
        try await fetch(hand, first: .open(name: p.name), most: p.most, by: .desk, p.attempt))
    case .vmFilePut:
      let p = try fromJSON(VmFilePutParams.self, params)
      let hand = try HandFile(of: p.hand, in: parts.data)
      try await lay(
        hand, first: .lay(name: p.name, bytes: p.bytes, sha256: p.sha256), bytes: p.bytes,
        sha256: p.sha256, by: .desk, p.attempt)
    case .vmSight, .vmPrograms, .vmLaunch, .vmAct: return try await atHands(method, params)
    default: return try await atWork(method, params)
    }
    return .object(["ok": .bool(true)])
  }

  // MARK: Asks and answers

  @discardableResult
  func ask(_ ask: DeskAsk, _ attempt: Int) async throws -> InsideSays {
    guard let run, run.attempt == attempt, !run.mayEnd, run.making == nil else {
      throw HelperFailure(.notFound, "this Mac does not run")
    }
    guard !run.isResting else { throw HelperFailure(.conflict, "this Mac rests") }
    let (number, one) = (desk.last + 1, Once<DeskAnswer>())
    desk.last = number
    desk.asked[number] = one
    defer { desk.asked[number] = nil }
    send(.desk(attempt: attempt, number: number, ask: ask))
    let answer = try await within(seconds: Self.deskPatience, parts.clock) { await one.wait() }
    switch answer {
    case nil: throw CancellationError()
    case .says(let says): return says
    case .refused(let why): throw HelperFailure(why)
    }
  }

  private static let strange = HelperFailure(.toolFailed, "this Mac said something else")

  /// Nobody inside who could say it: that is an answer of its own, and the owner decides.
  private func left(_ attempt: Int) async throws -> VmLeft {
    do {
      guard case .left(let isSecret, let hasApps) = try await ask(.inside(.left), attempt) else {
        throw Self.strange
      }
      return VmLeft(secure: isSecret, ownerApps: hasApps)
    } catch let failure as HelperFailure where failure.code == .unsupported {
      return VmLeft()
    }
  }

  // MARK: The picture

  /// Its pictures count from here on, as the first one may come before the answer.
  private func look(_ want: ScreenLook, _ attempt: Int) async throws {
    let isNew = desk.looks[want.number] == nil
    if isNew { desk.looks[want.number] = false }
    do { try await ask(.show(want), attempt) } catch {
      if isNew {
        desk.looks[want.number] = nil
        say(.hide(look: want.number), of: attempt)
      }
      throw error
    }
  }

  /// The next one of this capture comes only once the daemon has answered. `xinu-vm` holds the end of a computer in which
  /// foreign programs run, so that is seen to here: what nobody has asked for, and what comes before that answer, goes no
  /// further, and there is one open call for each capture.
  func pass(_ picture: ScreenPicture, of attempt: Int) {
    guard let line, desk.looks[picture.look] == false else { return }
    desk.looks[picture.look] = true
    var cursor: ComputerCursor?
    if let x = picture.x, let y = picture.y { cursor = ComputerCursor(x: x, y: y) }
    let frame = MacFrame(
      attempt: attempt, look: picture.look, data: picture.data.base64EncodedString(),
      app: picture.app, secure: picture.isSecret, cursor: cursor)
    Task {
      do {
        let answer = try await line.call(.daemonMacFrame, frame, as: MacFrameAnswer.self)
        taken(picture.look, of: attempt, isWanted: answer.wanted)
      } catch {
        // Lost on its way, it may have been the last one of a screen that stands still now. After a refusal none is wanted.
        let code = (error as? HelperFailure)?.code
        let isLost = code == .timeout || code == .outcomeUnknown
        taken(picture.look, of: attempt, isWanted: isLost)
        if isLost { say(.again(look: picture.look), of: attempt) }
      }
    }
  }

  private func taken(_ look: Int, of attempt: Int, isWanted: Bool) {
    guard run?.attempt == attempt, desk.looks[look] != nil else { return }
    desk.looks[look] = isWanted ? false : nil
    guard isWanted else { return say(.hide(look: look), of: attempt) }
    send(.shown(attempt: attempt, look: look))
  }

  /// Without waiting for the answer.
  private func say(_ ask: DeskAsk, of attempt: Int) {
    guard run?.attempt == attempt else { return }
    desk.last += 1
    send(.desk(attempt: attempt, number: desk.last, ask: ask))
  }

  // MARK: The one folder

  /// Which helper in the guest a file goes through.
  enum FileWay {
    case desk, work
    func ask(_ number: Int, _ ask: InsideAsk) -> DeskAsk {
      self == .desk ? .file(number: number, ask: ask) : .workFile(number: number, ask: ask)
    }
    func drop(_ number: Int) -> DeskAsk {
      self == .desk ? .dropFile(number: number) : .dropWorkFile(number: number)
    }
  }

  /// The bytes are counted here as they come, whatever the guest says of the size.
  func fetch(
    _ hand: HandFile, first: InsideAsk, most: Int, by way: FileWay, _ attempt: Int
  ) async throws -> VmFileWhole {
    let (number, began) = (nextFile(), parts.clock.millis())
    do {
      try await ask(way.ask(number, first), attempt)
      while true {
        guard
          case .piece(let data, let isLast) = try await ask(way.ask(number, .next), attempt)
        else { throw Self.strange }
        guard hand.bytes + data.count <= most else {
          throw HelperFailure(.unsupported, "this file is larger than one that is taken out")
        }
        try hand.append(data)
        if isLast { return VmFileWhole(bytes: hand.bytes, sha256: hand.digest) }
        try isInTime(began)
      }
    } catch {
      hand.remove()
      say(way.drop(number), of: attempt)
      throw error
    }
  }

  func lay(
    _ hand: HandFile, first: InsideAsk, bytes: Int, sha256: String, by way: FileWay,
    _ attempt: Int
  ) async throws {
    let other = HelperFailure(.invalidArgument, "this is another file than the one that was named")
    let (number, began) = (nextFile(), parts.clock.millis())
    var isLast = false
    do {
      try await ask(way.ask(number, first), attempt)
      while !isLast {
        let data = try hand.next(InsideSays.largestPiece)
        guard hand.bytes <= bytes, !data.isEmpty || hand.bytes == bytes else { throw other }
        let isWhole = hand.bytes == bytes
        guard !isWhole || hand.digest == sha256 else { throw other }
        isLast = isWhole
        try await ask(way.ask(number, .piece(data, isLast: isLast)), attempt)
        try isInTime(began)
      }
    } catch {
      say(way.drop(number), of: attempt)
      // With the last piece the guest gives it its name, so without an answer to that nobody knows.
      let code = (error as? HelperFailure)?.code
      guard isLast, code == nil || code == .timeout || code == .toolFailed else { throw error }
      throw HelperFailure(.outcomeUnknown, "nobody knows whether the file is there")
    }
  }

  private func nextFile() -> Int {
    desk.last += 1
    return desk.last
  }
  private func isInTime(_ began: Int) throws {
    guard parts.clock.millis() - began < Self.filePatience else {
      throw HelperFailure(.timeout, "this file took too long")
    }
  }
}

extension HelperFailure {
  fileprivate init(_ why: DeskFault) {
    switch why {
    case .unsupported: self.init(.unsupported, "nobody in this Mac does that yet")
    case .conflict: self.init(.conflict, "this Mac cannot do that now")
    case .invalid: self.init(.invalidArgument, "this Mac does not know what that is")
    case .notFound: self.init(.notFound, "there is no such thing in this Mac")
    case .timeout: self.init(.timeout, "nobody in this Mac answered in time")
    case .owner: self.init(.ownerInControl, "the owner has control of this Mac")
    case .tooLarge: self.init(.tooLarge, "this is more than it takes")
    case .failed: self.init(.toolFailed, "this Mac could not do that")
    case .permission: self.init(.permissionMissing, "the owner has not let our helper read windows")
    case .unknown:
      self.init(.outcomeUnknown, "the step was interrupted after input began; look again")
    case .secret: self.init(.policyBlocked, "only the owner fills in this field")
    }
  }
}

extension Touch {
  public init(_ event: InputEvent) throws {
    let strange = HelperFailure(.invalidArgument, "this Mac does not know this input")
    switch event {
    case .pointer(let p):
      guard let phase = Phase(rawValue: p.phase.rawValue),
        let button = Button(rawValue: p.button?.rawValue ?? Button.left.rawValue)
      else { throw strange }
      self = .pointer(phase: phase, x: p.x, y: p.y, button: button)
    case .scroll(let p): self = .scroll(x: p.x, y: p.y, dx: p.dx, dy: p.dy)
    case .key(let p): self = .key(code: p.code, isDown: p.down)
    case .text(let p): self = .text(p.text)
    case .unknown: throw strange
    }
  }
}

extension VmFileEntry {
  init(_ file: InsideFile) {
    self.init(name: file.name, kind: Kind(rawValue: file.kind.rawValue), bytes: file.bytes)
  }
}
