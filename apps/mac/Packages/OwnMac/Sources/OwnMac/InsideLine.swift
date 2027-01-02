import Foundation
import HostLine
import MacCore

/// One connection to the guest's helper at `LinkPort.desk`. The other side speaks first and shows the value of the helper;
/// before that nothing is written. Then an ask, its answer, and only then the next ask. It ends with the first line that is no
/// answer to what was asked, and when one does not come in time.
@MainActor final class InsideLine {
  private struct Waiting {
    let ask: InsideAsk
    /// In milliseconds of the clock: what it waits for the hello and for those before it counts too.
    let until: Int
    let done: CheckedContinuation<InsideSays, Never>
  }

  private let channel: LineChannel
  private let clock: any HostClock
  private let value: String
  private var isProven = false
  private var row: [Waiting] = []
  private var limit: Task<Void, Never>?
  /// Why it has ended.
  private(set) var ended: DeskFault?

  init(_ end: Int32, shows value: String, clock: any HostClock, until: Int) {
    let channel = LineChannel(descriptor: end, longest: InsideSays.longest)
    self.channel = channel
    self.clock = clock
    self.value = value
    closes(at: until, as: .unsupported)
    Task { [weak self] in
      for await line in channel.lines { self?.heard(line) }
      guard let self else { return }
      close(isProven ? .failed : .unsupported)
    }
  }
  deinit { channel.close(.exit) }

  func ask(_ ask: InsideAsk, within seconds: Double) async -> InsideSays {
    if let ended { return .refused(ended) }
    return await withCheckedContinuation { done in
      let until = clock.millis() + Int(seconds * 1000)
      row.append(Waiting(ask: ask, until: until, done: done))
      if isProven, row.count == 1 { sendFirst() }
    }
  }

  /// Only a counted write can still give its answer after cancellation.
  func stopTyping() {
    guard isProven, case .write? = row.first?.ask else { return close(.conflict) }
    channel.finishSending()
  }

  /// Whoever still waits gets this for an answer.
  func close(_ why: DeskFault) {
    guard ended == nil else { return }
    ended = why
    limit?.cancel()
    let left = row
    row = []
    channel.close(.exit)
    for one in left { one.done.resume(returning: .refused(why)) }
  }

  private func sendFirst() {
    guard let first = row.first else { return }
    guard let line = try? JSONEncoder().encode(first.ask) else { return close(.failed) }
    channel.send(line)
    closes(at: first.until, as: .timeout)
  }

  private func closes(at until: Int, as why: DeskFault) {
    let left = Double(until - clock.millis()) / 1000
    limit?.cancel()
    limit = Task { [weak self, clock] in
      guard (try? await clock.sleep(seconds: left)) != nil, !Task.isCancelled else { return }
      self?.close(why)
    }
  }

  private func heard(_ line: Data) {
    guard ended == nil else { return }
    guard isProven else {
      guard let hello = try? JSONDecoder().decode(InsideHello.self, from: line), hello.desk == value
      else { return close(.unsupported) }
      isProven = true
      limit?.cancel()
      return sendFirst()
    }
    // Nobody asked, or it says something else.
    guard let first = row.first, let says = try? JSONDecoder().decode(InsideSays.self, from: line),
      says.isAnswer(to: first.ask)
    else { return close(.failed) }
    limit?.cancel()
    row.removeFirst()
    first.done.resume(returning: says)
    sendFirst()
  }
}
