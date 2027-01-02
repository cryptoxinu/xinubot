import CryptoKit
import Darwin
import Foundation
import HelperCore

/// One file on its way between the daemon and the bot's Mac. It lies in `run/mac-files` of the data folder, under a name that
/// the daemon has made up, so no message names a place.
final class HandFile {
  static let folder = "run/mac-files"
  /// The same for the work of bots there (L60c).
  static let workFolder = "run/mac-work"
  private let path: String
  private let end: Int32
  private var hash = SHA256()
  /// So many went through here.
  private(set) var bytes = 0

  /// An empty one. A name that is taken is refused, whatever stands under it.
  convenience init(new hand: String, in data: URL, folder: String = folder) throws {
    try self.init(hand, data, folder, O_WRONLY | O_CREAT | O_EXCL)
  }

  /// One that the daemon has laid down. Only a plain file, and never through a link.
  convenience init(of hand: String, in data: URL, folder: String = folder) throws {
    try self.init(hand, data, folder, O_RDONLY | O_NONBLOCK)
    var about = stat()
    guard fstat(end, &about) == 0, about.st_mode & S_IFMT == S_IFREG, about.st_nlink == 1 else {
      throw Self.failed
    }
  }

  private init(_ hand: String, _ data: URL, _ folder: String, _ how: Int32) throws {
    guard UUID(uuidString: hand)?.uuidString.lowercased() == hand else {
      throw HelperFailure(.invalidArgument, "this is no name of a file on its way")
    }
    path = Disk.path(data.appending(path: "\(folder)/\(hand)"))
    end = open(path, how | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard end >= 0 else { throw Self.failed }
  }
  deinit { if end >= 0 { close(end) } }

  /// Of what went through here.
  var digest: String { hash.finalize().map { String(format: "%02x", $0) }.joined() }

  func append(_ data: Data) throws {
    var rest = data
    while !rest.isEmpty {
      let count = rest.withUnsafeBytes { write(end, $0.baseAddress, $0.count) }
      if count < 0 && errno == EINTR { continue }
      guard count > 0 else { throw Self.failed }
      rest = rest.dropFirst(count)
    }
    took(data)
  }

  /// Empty: that was all of it.
  func next(_ most: Int) throws -> Data {
    var piece = [UInt8](repeating: 0, count: most)
    while true {
      let count = read(end, &piece, most)
      if count < 0 && errno == EINTR { continue }
      guard count >= 0 else { throw Self.failed }
      let data = Data(piece[..<count])
      took(data)
      return data
    }
  }

  func remove() { unlink(path) }

  private func took(_ data: Data) {
    hash.update(data: data)
    bytes += data.count
  }
  private static let failed = HelperFailure(.toolFailed, "a file on its way could not be opened")
}
