import Darwin
import HelperCore
import LinkCore

extension RunningDaemon {
  /// Its channel is closed, and it has `first` seconds to end by itself. Then the signals follow. How it ended, or nil
  /// when it lives on.
  @discardableResult
  func end(within first: Double, _ clock: any HostClock) async -> DaemonExit? {
    channel.close(.exit)
    let more = LinkKeeper.orderly
    let steps: [(wait: Double, signal: Int32?)] = [(first, SIGTERM), (more, SIGKILL), (more, nil)]
    return await ends(steps, clock) ? ended() : nil
  }
}

extension Task where Success == Void, Failure == Never {
  /// Whether it is over by then. It goes on either way.
  func isOver(within seconds: Double, _ clock: any HostClock) async -> Bool {
    let isOver = Once<Bool>()
    let waiting = Task<Void, Never> {
      await self.value
      isOver.set(true)
    }
    let timer = Task<Void, Never> {
      if (try? await clock.sleep(seconds: seconds)) != nil { isOver.set(false) }
    }
    defer {
      timer.cancel()
      waiting.cancel()
    }
    return await isOver.wait() == true
  }
}
