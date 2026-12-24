/// Runs one piece of work at a time. All who ask while it runs share one more run, which begins after they asked, so
/// everybody gets a result that is newer than the question and nothing old is written over it.
public actor OneAtATime {
  private var current: Task<Void, Never>?
  private var next: Task<Void, Never>?

  public init() {}

  public func run(_ work: @escaping @Sendable () async -> Void) async {
    if let next { return await next.value }
    let before = current
    let task = Task {
      await before?.value
      if before != nil { promote() }
      await work()
      if next == nil { current = nil }
    }
    if before == nil { current = task } else { next = task }
    await task.value
  }

  private func promote() {
    current = next
    next = nil
  }
}
