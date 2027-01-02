import Darwin
import HelperCore
import LinkCore

/// What Xinu Host starts and keeps, one row each. The value is the role in its record, by which Stop finds it.
enum HostChild: String, Sendable, CaseIterable {
  /// Xinu Bot itself.
  case daemon
  /// The way in for the owner's devices.
  case link
  /// Speaks with the devices at home.
  case house
  /// The same for the house in which this Mac stands, when it helps the bot of another Mac (R-683).
  case helper
  /// Speaks with one device at home, for a connector.
  case near
  /// Runs the bot's Mac.
  case machine
  /// Asks Apple which macOS there is.
  case image

  /// macOS counts what it does as done by this app: the question "Local Network" names Xinu Host, and every other
  /// permission of this app is lent too. So such a one runs inside a profile that takes them away again.
  var keepsResponsibility: Bool { [.house, .helper, .near].contains(self) }
}

extension RunningDaemon {
  /// Waits for its end, and sends the signal each time that a wait was in vain. False when it lives on, as one can that
  /// waits inside the kernel.
  @discardableResult
  func ends(_ steps: [(wait: Double, signal: Int32?)], _ clock: any HostClock) async -> Bool {
    let ended = Task { await self.ended() }
    for (wait, signal) in steps {
      let isOver = Once<Bool>()
      let waiting = Task {
        _ = await ended.value
        isOver.set(true)
      }
      let timer = Task {
        if (try? await clock.sleep(seconds: wait)) != nil { isOver.set(false) }
      }
      let result = await isOver.wait()
      timer.cancel()
      waiting.cancel()
      if result == true { return true }
      if let signal { self.signal(signal) }
    }
    return false
  }
}
