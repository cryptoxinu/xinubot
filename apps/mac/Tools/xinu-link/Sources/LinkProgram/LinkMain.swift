import Darwin
import Foundation
import LinkCore
import LinkReal
import XinuProtocol
import XinuSigning

public enum LinkMain {
  /// The check runs outside the sandbox and only says whether there is a library. A start with the library needs the
  /// sandbox, and that is asked before anything here has a socket of its own (R-716).
  static func exitBeforeStart(
    _ arguments: [String], built: Bool, isConfined: @autoclosure () -> Bool, fixtures: Bool = false
  ) -> Int32? {
    switch Array(arguments.dropFirst()) {
    case [LinkExit.check]: built ? LinkExit.done : LinkExit.notBuilt
    case []: built ? isConfined() ? nil : LinkExit.blocked : fixtures ? nil : LinkExit.notBuilt
    default: LinkExit.badOrder
    }
  }

  public static func run(_ arguments: [String]) async {
    #if DEBUG
      let fixtures = true
    #else
      let fixtures = false
    #endif
    if let status = exitBeforeStart(
      arguments, built: RealCarrier.isBuilt, isConfined: Confinement.holds, fixtures: fixtures)
    {
      exit(status)
    }
    let carrier: (any LinkCarrier)?
    #if DEBUG
      // A build for tests says itself which of the two it takes: by the address of the relay.
      carrier = AnyCarrier()
    #else
      carrier = try? RealCarrier.make()
    #endif
    guard let carrier else { exit(LinkExit.blocked) }
    // No picture of the memory, which holds the key, and no end by a socket that was closed.
    var none = rlimit(rlim_cur: 0, rlim_max: 0)
    setrlimit(RLIMIT_CORE, &none)
    signal(SIGPIPE, SIG_IGN)
    let words = Words()
    let program = LinkProgram(
      carrier: carrier, freeRelays: RealCarrier.freeRelays, words: { words.count },
      report: { report in
        guard let line = try? JSONEncoder().encode(report) else { return }
        Lines.write(line)
      })
    for await line in Lines.read() {
      guard await program.take(line) else {
        await program.end()
        exit(LinkExit.badOrder)
      }
    }
    // Xinu Host closed the channel or is gone. Nothing of the link may stay without it.
    await program.end()
    exit(LinkExit.done)
  }
}

#if DEBUG
  private struct AnyCarrier: LinkCarrier {
    func endpoint(
      secret: Data, relay: LinkRelay?, accepts: Bool
    ) async throws -> any LinkEndpoint {
      // As a library may do it. The test looks for these words everywhere.
      for output in [FileHandle.standardOutput, .standardError] {
        let id = LinkKeys.publicKey(of: secret) ?? ""
        try? output.write(contentsOf: Data("placed on \(relay?.url ?? "") as \(id)\n".utf8))
      }
      let carrier: any LinkCarrier =
        LoopbackCarrier.port(of: relay) == nil ? try RealCarrier.make() : LoopbackCarrier()
      return try await carrier.endpoint(secret: secret, relay: relay, accepts: accepts)
    }
  }
#endif

/// Descriptor 3: one line of JSON each way.
private enum Lines {
  private static let channel: Int32 = 3
  private static let longest = 1024 * 1024
  private static let writer = DispatchQueue(label: "link.write")

  static func write(_ line: Data) {
    writer.async {
      var rest = line + [10]
      while !rest.isEmpty {
        let count = rest.withUnsafeBytes { Darwin.write(channel, $0.baseAddress, $0.count) }
        if count < 0 && errno == EINTR { continue }
        guard count > 0 else { return }
        rest = Data(rest.dropFirst(count))
      }
    }
  }

  static func read() -> AsyncStream<Data> {
    let (lines, sink) = AsyncStream.makeStream(of: Data.self)
    Thread.detachNewThread {
      var chunk = [UInt8](repeating: 0, count: 64 * 1024)
      var rest = Data()
      while true {
        let count = Darwin.read(channel, &chunk, chunk.count)
        if count < 0 && errno == EINTR { continue }
        guard count > 0, rest.count <= longest else { break }
        rest += chunk[..<count]
        while let end = rest.firstIndex(of: 10) {
          sink.yield(Data(rest[..<end]))
          rest = Data(rest[(end + 1)...])
        }
      }
      sink.finish()
    }
    return lines
  }
}

/// Whatever the library writes to our output by itself is counted and thrown away: it may name an address or a key.
private final class Words: Sendable {
  private let lines = Counter()
  var count: Int { lines.value }

  init() {
    var ends: [Int32] = [-1, -1]
    guard pipe(&ends) == 0 else { return }
    dup2(ends[1], 1)
    dup2(ends[1], 2)
    close(ends[1])
    let (from, lines) = (ends[0], lines)
    Thread.detachNewThread {
      var chunk = [UInt8](repeating: 0, count: 4096)
      while true {
        let count = Darwin.read(from, &chunk, chunk.count)
        if count < 0 && errno == EINTR { continue }
        guard count > 0 else { return }
        lines.add(chunk[..<count].count { $0 == 10 })
      }
    }
  }
}
