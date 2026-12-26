import Darwin
import Foundation
import Synchronization

enum DownloadFault: Error, Equatable {
  /// An answer that is not the file, or one from an address that is not allowed.
  case answer(Int)
  case address
  case write(Int32)
  /// More than anybody has made room for.
  case size
  /// Less came than was said.
  case short
}

/// Fetches one very large file right to its place: the system's own way puts it into a temporary folder first, which may lie
/// on another disk. A connection that breaks is taken up again where it broke.
final class Download: NSObject, URLSessionDataDelegate {
  /// In a row, without a byte in between.
  static let tries = 8

  private struct State {
    var got = 0
    var whole: Int?
    /// What the server calls this very file. Another one is never put behind the first part.
    var tag: String?
    var fault: DownloadFault?
    var done: CheckedContinuation<Void, any Error>?
  }

  private let source: URL
  private let most: Int
  private let isAllowed: @Sendable (URL) -> Bool
  private let percent: @Sendable (Int) -> Void
  private let file: Int32
  private let state = Mutex(State())

  init(
    _ source: URL, to place: URL, most: Int, isAllowed: @escaping @Sendable (URL) -> Bool,
    percent: @escaping @Sendable (Int) -> Void
  ) throws {
    guard isAllowed(source) else { throw DownloadFault.address }
    self.source = source
    self.most = most
    self.isAllowed = isAllowed
    self.percent = percent
    file = open(
      place.path(percentEncoded: false), O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_CLOEXEC,
      0o600)
    guard file >= 0 else { throw DownloadFault.write(errno) }
  }
  deinit { close(file) }

  /// `wait` is called before each new try with the number of those that brought nothing.
  func run(
    _ settings: URLSessionConfiguration = .ephemeral, wait: @Sendable (Int) async throws -> Void
  ) async throws {
    let session = URLSession(configuration: settings, delegate: self, delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    var (inVain, before) = (0, 0)
    while true {
      do { return try await once(session) } catch {
        let got = state.withLock { $0.got }
        inVain = got > before ? 1 : inVain + 1
        before = got
        // What the server refuses, or this disk, is no better a minute later.
        guard !(error is DownloadFault) || error as? DownloadFault == .short,
          inVain < Self.tries
        else { throw error }
        try await wait(inVain)
      }
    }
  }

  private func once(_ session: URLSession) async throws {
    var request = URLRequest(url: source)
    let (got, tag) = state.withLock { state in
      // Without a name for the file nobody knows whether the rest belongs to it.
      state.fault = nil
      return (state.got, state.tag)
    }
    if got > 0, let tag {
      request.setValue("bytes=\(got)-", forHTTPHeaderField: "Range")
      request.setValue(tag, forHTTPHeaderField: "If-Range")
    }
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
      state.withLock { $0.done = done }
      session.dataTask(with: request).resume()
    }
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    guard let to = request.url, isAllowed(to) else {
      state.withLock { $0.fault = .address }
      completionHandler(nil)
      return task.cancel()
    }
    completionHandler(request)
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void
  ) {
    let answer = response as? HTTPURLResponse
    let code = answer?.statusCode ?? 0
    let tag = answer?.value(forHTTPHeaderField: "ETag")
    let length = Int(clamping: response.expectedContentLength)
    var restarted = false
    let isGood = state.withLock { state -> Bool in
      if state.fault != nil { return false }
      guard length <= most else {
        state.fault = .size
        return false
      }
      switch code {
      case 200:
        // From the beginning, also when only the rest was asked for.
        guard ftruncate(file, 0) == 0 else {
          state.fault = .write(errno)
          return false
        }
        restarted = state.got > 0
        state.got = 0
        state.whole = length > 0 ? length : nil
        state.tag = tag
      case 206:
        guard state.got > 0, let tag, tag == state.tag, length > 0, length <= most - state.got
        else {
          state.fault = .answer(code)
          return false
        }
        let total = state.got + length
        guard state.whole == nil || state.whole == total,
          answer?.value(forHTTPHeaderField: "Content-Range")
            == "bytes \(state.got)-\(total - 1)/\(total)"
        else {
          state.fault = .answer(code)
          return false
        }
        state.whole = total
      case 500...599:
        // The server's own trouble may pass.
        state.fault = .short
        return false
      default:
        state.fault = .answer(code)
        return false
      }
      return true
    }
    if restarted { percent(0) }
    completionHandler(isGood ? .allow : .cancel)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    var isOver = false
    let now = state.withLock { state -> Int? in
      guard state.fault == nil else { return nil }
      guard state.got + data.count <= most else {
        state.fault = .size
        isOver = true
        return nil
      }
      let written = data.withUnsafeBytes { bytes -> Bool in
        var sent = 0
        while sent < bytes.count {
          let count = pwrite(
            file, bytes.baseAddress! + sent, bytes.count - sent, off_t(state.got + sent))
          if count < 0 && errno == EINTR { continue }
          guard count > 0 else { return false }
          sent += count
        }
        return true
      }
      guard written else {
        state.fault = .write(errno)
        isOver = true
        return nil
      }
      state.got += data.count
      return state.whole.map { min(state.got * 100 / $0, 100) }
    }
    if isOver { dataTask.cancel() }
    if let now { percent(now) }
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?
  ) {
    let (done, fault) = state.withLock {
      state -> (CheckedContinuation<Void, any Error>?, (any Error)?) in
      defer { state.done = nil }
      if let fault = state.fault { return (state.done, fault) }
      if let error { return (state.done, error) }
      var info = stat()
      guard fstat(file, &info) == 0 else { return (state.done, DownloadFault.write(errno)) }
      let isWhole =
        state.got > 0 && info.st_size == off_t(state.got)
        && (state.whole == nil || state.whole == state.got)
      return (state.done, isWhole ? nil : DownloadFault.short)
    }
    if let fault { done?.resume(throwing: fault) } else { done?.resume() }
  }
}
