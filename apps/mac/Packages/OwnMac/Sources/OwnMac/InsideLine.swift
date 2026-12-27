import Foundation
import HelperCore
import MacCore

/// One connection to the guest's helper at `LinkPort.desk`: an ask, its answer, and only then the next ask. It ends with the
/// first line that is no answer to what was asked, and when one does not come in time.
@MainActor final class InsideLine {
  private struct Waiting {
    let ask: InsideAsk
    let within: Double
    let done: CheckedContinuation<InsideSays, Never>
  }

  private let channel: LineChannel
  private let clock: any HostClock
  private var row: [Waiting] = []
  private var limit: Task<Void, Never>?
  /// Why it has ended.
  private(set) var ended: DeskFault?

  init(_ end: Int32, clock: any HostClock) {
    let channel = LineChannel(descriptor: end, longest: InsideSays.longest)
    self.channel = channel
    self.clock = clock
    Task { [weak self] in
      for await line in channel.lines { self?.heard(line) }
      self?.close(.failed)
    }
  }
  deinit { channel.close(.exit) }

  func ask(_ ask: InsideAsk, within seconds: Double) async -> InsideSays {
    if let ended { return .refused(ended) }
    return await withCheckedContinuation { done in
      row.append(Waiting(ask: ask, within: seconds, done: done))
      if row.count == 1 { sendFirst() }
    }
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
    let within = first.within
    limit = Task { [weak self, clock] in
      guard (try? await clock.sleep(seconds: within)) != nil, !Task.isCancelled else { return }
      self?.close(.timeout)
    }
  }

  private func heard(_ line: Data) {
    guard ended == nil else { return }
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
