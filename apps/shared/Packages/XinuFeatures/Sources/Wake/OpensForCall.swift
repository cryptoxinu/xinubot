import Observation
import XinuSync

extension Client {
  /// The open app, for a bot that was called by its name. The window comes to the front at that moment, so the app may
  /// still be opening or asking its owner. Nil when it stays closed: nobody is waited for longer than this.
  func opens(within limit: Duration = .seconds(5)) async -> Workspace? {
    let (opened, told) = AsyncStream<Workspace>.makeStream()
    let looking = Task {
      for await session in Observations({ WindowSession(self) }) {
        if case .open(let workspace) = session { told.yield(workspace) }
      }
    }
    let ending = Task {
      try? await Task.sleep(for: limit)
      told.finish()
    }
    defer {
      looking.cancel()
      ending.cancel()
    }
    for await workspace in opened { return workspace }
    return nil
  }
}
