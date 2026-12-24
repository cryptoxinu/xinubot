import Foundation
import Synchronization
import XinuStore

/// Carries files to the host. With a name for the system it does so in a session of the system's own, which goes on
/// while the app is not in front and wakes it when all are through.
///
/// One object lives as long as the app, for the system allows one session of a name. A transfer that is still on its
/// way when the app asks for the same file again is joined and not begun a second time.
public final class UploadCarrier: NoRedirects, URLSessionDataDelegate, @unchecked Sendable {
  private struct Job {
    var body = Data()
    var share: (@Sendable (Double) -> Void)?
    var waiter: CheckedContinuation<(answer: WireAnswer, nonce: String), any Error>?
  }
  private struct State {
    /// By the nonce of the try, for a new try can begin before the last word about an old one is here.
    var jobs: [String: Job] = [:]
    /// Ended while nobody waited for them, by the name of the file.
    var ended: [String: (answer: WireAnswer, nonce: String)] = [:]
    var settled: [CheckedContinuation<Void, Never>] = []
  }
  /// Written on each transfer, so that it is known again when the app was away.
  private struct Label: Codable {
    let name: String
    let nonce: String
  }

  private let state = Mutex(State())
  private let copies: URL?
  /// The session of the system, and the one of the app itself.
  private var background: URLSession?
  private var plain: URLSession!

  /// `copies` is a folder for what is on its way in the system's session. The store itself cannot be read while the
  /// phone is locked. A copy here can be read on by whoever has it open already, and by nobody else.
  public init(background: (name: String, copies: URL)? = nil) {
    copies = background?.copies
    super.init()
    if let background {
      self.background = session(.background(withIdentifier: background.name))
    }
    plain = session(.ephemeral)
  }

  private func session(_ configuration: URLSessionConfiguration) -> URLSession {
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    configuration.urlCredentialStorage = nil
    configuration.httpMaximumConnectionsPerHost = Uploads.atOnce
    // The host may take a while to store the last part of a large file.
    configuration.timeoutIntervalForRequest = 60
    return URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
  }

  private static func label(_ task: URLSessionTask) -> Label? {
    task.taskDescription.flatMap { try? JSONDecoder().decode(Label.self, from: Data($0.utf8)) }
  }

  func carry(
    _ request: URLRequest, _ file: Store.OwnFile, name: String, nonce: String,
    share: @escaping @Sendable (Double) -> Void
  ) async throws -> (answer: WireAnswer, nonce: String) {
    if let ended = state.withLock({ $0.ended.removeValue(forKey: name) }) { return ended }
    for old in await background?.allTasks ?? [] where old.state == .running {
      if let label = Self.label(old), label.name == name {
        return try await wait(for: old, label, share)
      }
    }
    let label = Label(name: name, nonce: nonce)
    let task: URLSessionUploadTask
    switch (file, background) {
    case (.disk(let url), let background?):
      task = background.uploadTask(with: request, fromFile: try copy(url, label))
    case (.disk(let url), nil): task = plain.uploadTask(with: request, fromFile: url)
    // The system takes files only, and bytes that are no file may not become one.
    case (.memory(let data), _): task = plain.uploadTask(with: request, from: data)
    }
    task.taskDescription = String(decoding: try JSONEncoder().encode(label), as: UTF8.self)
    return try await wait(for: task, label, share)
  }

  /// Whoever waits can go: then a transfer of the system goes on, and its end is kept for the next who asks.
  private func wait(
    for task: URLSessionTask, _ label: Label, _ share: @escaping @Sendable (Double) -> Void
  ) async throws -> (answer: WireAnswer, nonce: String) {
    let staysWithoutUs = task is URLSessionUploadTask && copies != nil
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let before = state.withLock { state in
          let before = state.jobs[label.nonce]?.waiter
          state.jobs[label.nonce, default: Job()].share = share
          state.jobs[label.nonce]?.waiter = continuation
          return before
        }
        before?.resume(throwing: CancellationError())
        task.resume()
        if Task.isCancelled { leave(label, task, staysWithoutUs) }
      }
    } onCancel: {
      leave(label, task, staysWithoutUs)
    }
  }

  private func leave(_ label: Label, _ task: URLSessionTask, _ stays: Bool) {
    guard stays else { return task.cancel() }
    let waiter = state.withLock { state in
      defer {
        state.jobs[label.nonce]?.waiter = nil
        state.jobs[label.nonce]?.share = nil
      }
      return state.jobs[label.nonce]?.waiter
    }
    waiter?.resume(throwing: CancellationError())
  }

  /// Nothing needs the file any more.
  func end(_ name: String) async {
    state.withLock { $0.ended[name] = nil }
    for task in await allTasks() where Self.label(task)?.name == name { task.cancel() }
  }

  private func allTasks() async -> [URLSessionTask] {
    await (background?.allTasks ?? []) + plain.allTasks
  }

  /// Waits until nothing of the system's session is on its way any more.
  public func settled() async {
    guard await background?.allTasks.isEmpty == false else { return }
    await withCheckedContinuation { continuation in
      state.withLock { $0.settled.append(continuation) }
    }
  }

  // MARK: Copies

  private func copy(_ url: URL, _ label: Label) throws -> URL {
    guard let copies else { return url }
    try FileManager.default.createDirectory(at: copies, withIntermediateDirectories: true)
    let copy = copies.appending(path: label.nonce)
    try? FileManager.default.removeItem(at: copy)
    try FileManager.default.copyItem(at: url, to: copy)
    #if os(iOS)
      try FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: copy.path)
    #endif
    return copy
  }

  /// Ends every transfer, as when the pairing ends, and takes the copies away.
  public func drop() async {
    for task in await allTasks() { task.cancel() }
    state.withLock { $0.ended = [:] }
    if let copies { try? FileManager.default.removeItem(at: copies) }
  }

  // MARK: What the session tells

  public func urlSession(
    _ session: URLSession, task: URLSessionTask, didSendBodyData sent: Int64, totalBytesSent: Int64,
    totalBytesExpectedToSend all: Int64
  ) {
    guard all > 0, let nonce = Self.label(task)?.nonce else { return }
    state.withLock { $0.jobs[nonce]?.share }?(Double(totalBytesSent) / Double(all))
  }

  public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data)
  {
    guard let label = Self.label(dataTask) else { return }
    state.withLock {
      // An answer to an upload is a line. Nobody needs more of a longer one.
      if $0.jobs[label.nonce, default: Job()].body.count < 1 << 16 {
        $0.jobs[label.nonce]?.body.append(data)
      }
    }
  }

  public func urlSession(
    _ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?
  ) {
    guard let label = Self.label(task) else { return }
    if let copies { try? FileManager.default.removeItem(at: copies.appending(path: label.nonce)) }
    let answer = Result { () throws -> (answer: WireAnswer, nonce: String) in
      if let error { throw (error as? URLError).map(URLSessionTransport.reason) ?? error }
      let body = state.withLock { $0.jobs[label.nonce]?.body ?? Data() }
      return (try WireAnswer(task.response, body), label.nonce)
    }
    let waiter = state.withLock { state in
      let waiter = state.jobs.removeValue(forKey: label.nonce)?.waiter
      if waiter == nil, copies != nil, let answer = try? answer.get() {
        state.ended[label.name] = answer
      }
      return waiter
    }
    waiter?.resume(with: answer)
    Task { [self] in
      guard await background?.allTasks.isEmpty != false else { return }
      let settled = state.withLock { state in
        defer { state.settled = [] }
        return state.settled
      }
      for waiter in settled { waiter.resume() }
    }
  }
}
