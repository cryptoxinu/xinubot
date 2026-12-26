import Darwin
import HelperCore
import LinkCore

extension RunningDaemon {
  /// Its channel is closed, and it has `first` seconds to end by itself. Then the signals follow.
  func end(within first: Double, _ clock: any HostClock) async {
    channel.close(.exit)
    let ended = Task { _ = await self.ended() }
    let steps: [(Double, Int32?)] = [
      (first, SIGTERM), (LinkKeeper.orderly, SIGKILL), (LinkKeeper.orderly, nil),
    ]
    for (seconds, signal) in steps {
      if await ended.isOver(within: seconds, clock) { return }
      if let signal { self.signal(signal) }
    }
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
