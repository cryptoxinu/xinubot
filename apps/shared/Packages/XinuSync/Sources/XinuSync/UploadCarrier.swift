import Foundation
import Synchronization
import XinuStore

/// Carries files to the host. With a name for the system it does so in a session of the system's own, which goes on
/// while the app is not in front and wakes it when all are through.
///
/// One object lives as long as the app, for the system allows one session of a name. A transfer that is still on its
/// way when the app asks for the same file again is joined and not begun a second time.
public final class UploadCarrier: NoRedirects, URLSessionDataDelegate, @unchecked Sendable {
  typealias Carried = (answer: WireAnswer, nonce: String)
  private struct Job {
    var body = Data()
    var share: (@Sendable (Double) -> Void)?
    var waiter: CheckedContinuation<Carried, any Error>?
  }
  /// How a transfer ended while nobody waited for it. A failure counts too, for someone may be about to wait.
  private struct End {
    let nonce: String
    let result: Result<Carried, any Error>
  }
  private struct State {
    /// By the nonce of the try, for a new try can begin before the last word about an old one is here.
    var jobs: [String: Job] = [:]
    /// Ended while nobody waited for them, by the name of the file.
    var ended: [String: End] = [:]
  }
  /// A good answer, on the disk until the store has noted the upload. The store cannot be open while the phone is locked,
  /// and the app may be ended before it is: without this the file would go up once more.
  private struct Kept: Codable {
    let nonce: String
    let status: Int
    let headers: [String: String]
    let body: Data
    let at: Date
  }
  /// The host lets this device name an upload for a day.
  private static let keptFor: TimeInterval = 23 * 60 * 60

  /// Written on each transfer, so that it is known again when the app was away.
  private struct Label: Codable {
    let name: String
    let nonce: String
  }

  private let state = Mutex(State())
  private let copies: URL?
  /// What lies there is locked with the phone. The disk of a Mac knows no such lock.
  private let locks: Bool
  /// The session of the system, and the one of the app itself.
  private var background: URLSession?
  private var plain: URLSession!
  var carriesOn: Bool { background != nil }

  /// `copies` is a folder for what is on its way in the system's session. The store itself cannot be read while the
  /// phone is locked. A copy here can be read on by whoever has it open already, and by nobody else.
  public convenience init(background: (name: String, copies: URL)? = nil) {
    self.init(
      system: background.map { .background(withIdentifier: $0.name) }, copies: background?.copies,
      locks: background != nil)
  }

  init(system: URLSessionConfiguration?, copies: URL?, locks: Bool = false) {
    self.copies = copies
    self.locks = locks
    super.init()
    background = system.map { session($0) }
    plain = session(.ephemeral)
    dropOldAnswers()
  }

  private func session(_ configuration: URLSessionConfiguration) -> URLSession {
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    configuration.urlCredentialStorage = nil
    // One that waits for a free connection would run out of time.
    configuration.httpMaximumConnectionsPerHost = Transfers.Room.system.up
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
  ) async throws -> Carried {
    let ended = state.withLock { $0.ended.removeValue(forKey: name) }
    if let carried = try? ended?.result.get() ?? kept(name) { return carried }
    for old in await background?.allTasks ?? [] where old.state == .running {
      if let label = Self.label(old), label.name == name {
        return try await wait(for: old, label, share)
      }
    }
    let label = Label(name: name, nonce: nonce)
    let task: URLSessionUploadTask
    switch (file, background) {
    case (.disk(let url), let background?):
      task = background.uploadTask(with: request, fromFile: try copy(url, nil, label))
    case (.slice(let url, let range), let background?):
      task = background.uploadTask(with: request, fromFile: try copy(url, range, label))
    case (.disk(let url), nil): task = plain.uploadTask(with: request, fromFile: url)
    case (.slice(let url, let range), nil):
      task = plain.uploadTask(with: request, from: try Self.bytes(url, range))
    // The system takes files only. What lies nowhere, or lies sealed, may not lie open on the disk for it.
    case (.sealed(let file, let range), _):
      task = plain.uploadTask(with: request, from: try file.bytes(range))
    case (.memory(let data), _): task = plain.uploadTask(with: request, from: data)
    }
    task.taskDescription = String(decoding: try JSONEncoder().encode(label), as: UTF8.self)
    return try await wait(for: task, label, share)
  }

  /// Whoever waits can go: then a transfer of the system goes on, and its end is kept for the next who asks.
  private func wait(
    for task: URLSessionTask, _ label: Label, _ share: @escaping @Sendable (Double) -> Void
  ) async throws -> Carried {
    let staysWithoutUs = task is URLSessionUploadTask && copies != nil
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let (before, ended) = state.withLock { state in
          // A transfer that was found on its way can have ended since.
          if let end = state.ended[label.name], end.nonce == label.nonce {
            state.ended[label.name] = nil
            return (Job().waiter, Optional(end.result))
          }
          let before = state.jobs[label.nonce]?.waiter
          state.jobs[label.nonce, default: Job()].share = share
          state.jobs[label.nonce]?.waiter = continuation
          return (before, nil)
        }
        if let ended { return continuation.resume(with: ended) }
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

  /// Nothing needs the transfers of this name and of its parts any more, or the store has noted them.
  func end(_ name: String) async {
    let isMeant = { (other: String) in other == name || other.hasPrefix(name + "-") }
    state.withLock { state in state.ended = state.ended.filter { !isMeant($0.key) } }
    for task in await allTasks() {
      if let label = Self.label(task), isMeant(label.name) { task.cancel() }
    }
    for (url, other) in answers() where isMeant(other) {
      try? FileManager.default.removeItem(at: url)
    }
  }

  private func allTasks() async -> [URLSessionTask] {
    await (background?.allTasks ?? []) + plain.allTasks
  }

  // MARK: Copies

  /// Mapped, so that the parts of many files do not fill the memory.
  static func bytes(_ url: URL, _ range: Range<Int>) throws -> Data {
    let all = try Data(contentsOf: url, options: .alwaysMapped)
    guard range.upperBound <= all.count else { throw CocoaError(.fileReadCorruptFile) }
    return all[range]
  }

  private func copy(_ url: URL, _ range: Range<Int>?, _ label: Label) throws -> URL {
    guard let copies else { return url }
    try FileManager.default.createDirectory(at: copies, withIntermediateDirectories: true)
    let copy = copies.appending(path: label.nonce)
    try? FileManager.default.removeItem(at: copy)
    if let range {
      try Self.bytes(url, range).write(to: copy)
    } else {
      try FileManager.default.copyItem(at: url, to: copy)
    }
    if locks {
      try FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: copy.path)
    }
    return copy
  }

  private static let answer = "answer"

  private func answers() -> [(url: URL, name: String)] {
    let all = copies.flatMap {
      try? FileManager.default.contentsOfDirectory(at: $0, includingPropertiesForKeys: nil)
    }
    return (all ?? []).filter { $0.pathExtension == Self.answer }
      .map { ($0, $0.deletingPathExtension().lastPathComponent) }
  }

  /// Only the way it can be written while the phone is locked. It names a file by its digest and says nothing of it.
  private func keep(_ carried: Carried, _ name: String) {
    guard let copies, (200..<300).contains(carried.answer.status) else { return }
    let kept = Kept(
      nonce: carried.nonce, status: carried.answer.status, headers: carried.answer.headers,
      body: carried.answer.body, at: Date())
    let options: Data.WritingOptions =
      locks ? [.atomic, .completeFileProtectionUnlessOpen] : .atomic
    // Without it the file goes up once more.
    try? JSONEncoder().encode(kept)
      .write(to: copies.appending(path: "\(name).\(Self.answer)"), options: options)
  }

  private func kept(_ name: String) throws -> Carried? {
    guard let url = answers().first(where: { $0.name == name })?.url else { return nil }
    let kept = try JSONDecoder().decode(Kept.self, from: Data(contentsOf: url))
    guard -kept.at.timeIntervalSinceNow < Self.keptFor else { return nil }
    return (WireAnswer(status: kept.status, headers: kept.headers, body: kept.body), kept.nonce)
  }

  private func dropOldAnswers() {
    for (url, _) in answers() {
      let changed = try? url.resourceValues(forKeys: [.contentModificationDateKey])
        .contentModificationDate
      if let changed, -changed.timeIntervalSinceNow > Self.keptFor {
        try? FileManager.default.removeItem(at: url)
      }
    }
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
        // One that was begun before the app was ended has no job here yet.
        $0.jobs[label.nonce, default: Job()].body.append(data)
      }
    }
  }

  public func urlSession(
    _ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?
  ) {
    guard let label = Self.label(task) else { return }
    let answer = Result { () throws -> Carried in
      if let error { throw (error as? URLError).map(URLSessionTransport.reason) ?? error }
      let body = state.withLock { $0.jobs[label.nonce]?.body ?? Data() }
      return (try WireAnswer(task.response, body), label.nonce)
    }
    if session === background, let carried = try? answer.get() { keep(carried, label.name) }
    if let copies { try? FileManager.default.removeItem(at: copies.appending(path: label.nonce)) }
    let waiter = state.withLock { state in
      let waiter = state.jobs.removeValue(forKey: label.nonce)?.waiter
      if waiter == nil, copies != nil {
        state.ended[label.name] = End(nonce: label.nonce, result: answer)
      }
      return waiter
    }
    waiter?.resume(with: answer)
  }
}
