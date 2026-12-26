import Darwin
import HelperCore

/// What is left of a recorded process and its group.
struct Remains: Sendable, Equatable {
  enum State: Sendable { case gone, there, unknown }
  /// Those that are certainly ours. Only these may be signalled.
  var ours: [Int32] = []
  /// Something was there of which nobody can say whose it is, or the kernel did not answer.
  var isUnclear = false

  var state: State { !ours.isEmpty ? .there : isUnclear ? .unknown : .gone }
}

extension ProcessTable {
  func remains(of record: ProcessRecord) -> Remains {
    let now = boot()
    if let then = record.boot, let now, then != now { return Remains() }
    var left = Remains()
    var leads = false
    switch look(record.pid) {
    case .unknown:
      left.isUnclear = true
      return left
    case .gone: break
    case .there(let facts):
      // The number went to a process that has nothing to do with us, which it cannot while a member of the group lives.
      if facts.seconds != record.startedAt { return left }
      if let micros = record.startedMicros, micros != facts.micros { return left }
      guard facts.account == getuid() else {
        left.isUnclear = true
        return left
      }
      leads = true
      left.ours.append(record.pid)
    }
    guard record.group else { return left }
    guard let members = members(of: record.pid) else {
      left.isUnclear = true
      return left
    }
    // Without its leader a group is the recorded one only in the same start of the Mac. When that cannot be said, its
    // members are nobody's: they are not signalled, and the record stays.
    let isSameStart = now != nil && record.boot == now
    for (pid, facts) in members.sorted(by: { $0.key < $1.key })
    where pid != record.pid && pid != getpid() {
      let isLater =
        (facts.seconds, facts.micros) >= (record.startedAt, record.startedMicros ?? 0)
      if facts.account == getuid() && (leads || isSameStart && isLater) {
        left.ours.append(pid)
      } else {
        left.isUnclear = true
      }
    }
    return left
  }
}

extension RunFolder {
  /// Forgets a record only when nothing of its process and its group is left.
  func settle(_ record: ProcessRecord, _ table: any ProcessTable) {
    if table.remains(of: record).state == .gone { remove(pid: record.pid) }
  }

  /// Ends what an earlier Xinu Host has started and left behind, and nothing of `known`. False when one lives on, or when
  /// nobody can say whether there is one.
  func endsEarlier(
    _ child: HostChild, but known: Set<Int32> = [], _ table: any ProcessTable,
    _ clock: any HostClock
  ) async -> Bool {
    let all = records()
    guard all.isWhole else { return false }
    for record in all.all where record.role == child.rawValue && !known.contains(record.pid) {
      for (signal, steps) in [(SIGTERM, 60), (SIGKILL, 20)] {
        for pid in table.remains(of: record).ours { table.signal(pid, signal) }
        for _ in 0..<steps where table.remains(of: record).state == .there {
          try? await clock.sleep(seconds: 0.1)
        }
      }
      guard table.remains(of: record).state == .gone, remove(pid: record.pid) else { return false }
    }
    return true
  }
}
