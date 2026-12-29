import CryptoKit
import Foundation

/// The work of bots in the guest's second account (L60c; R-682): programs, each in the folder of its project.

/// Tells the helper of the account for work from any other program there. It comes from the `DeskValue` in one direction: who
/// knows it does not know that one, by which the helper of the desktop is told.
public enum WorkValue {
  public static func of(_ desk: String) -> String {
    SHA256.hash(data: Data("work:\(desk)".utf8)).map { byte in
      (byte < 16 ? "0" : "") + String(byte, radix: 16)
    }.joined()
  }
}

/// The ids that the daemon makes. They name folders in the guest, so nothing else is taken for one.
public enum WorkId {
  public static func isProject(_ text: String) -> Bool { isOne(text, "dpr_") }
  public static func isJob(_ text: String) -> Bool { isOne(text, "djb_") }

  private static func isOne(_ text: String, _ kind: String) -> Bool {
    text.hasPrefix(kind) && text.utf8.count == kind.utf8.count + 26
      && text.utf8.dropFirst(kind.utf8.count).allSatisfy {
        (48...57).contains($0) || (65...90).contains($0)
      }
  }
}

/// One program. It has no keyboard, and what it reads is said to it in full, or nothing.
public struct WorkOrder: Codable, Equatable, Sendable, CustomStringConvertible {
  public var job: String
  public var project: String
  public var argv: [String]
  /// Its own way out. Nil: it has none.
  public var way: ProxyCredential?
  /// It gets something to read.
  public var talks: Bool
  /// The vendor's program, by its name, with the sign-in that it keeps there. Nil: any other program, which sees neither.
  public var agent: String?
  public var seconds: Int
  public var diskBytes: Int

  public init(
    job: String, project: String, argv: [String], way: ProxyCredential? = nil, talks: Bool = false,
    agent: String? = nil, seconds: Int, diskBytes: Int
  ) {
    self.job = job
    self.project = project
    self.argv = argv
    self.way = way
    self.talks = talks
    self.agent = agent
    self.seconds = seconds
    self.diskBytes = diskBytes
  }

  /// Without the credential and without the words of the command.
  public var description: String { "\(job) in \(project)" }
}

/// Why a program ended.
public enum WorkEnd: String, Codable, Sendable {
  case exit, signal, time, memory, processes, disk, output, stopped
}

/// How a program stands, with a piece of what it has written.
public struct WorkSeen: Codable, Equatable, Sendable {
  public enum State: String, Codable, Sendable { case running, over, gone }
  public static let mostLeft = 20
  public static let nameLength = 100

  public var state: State
  public var end: WorkEnd?
  public var exitCode: Int?
  /// The names of what it had left running, which was ended with it.
  public var left: [String]
  /// All that it has written so far.
  public var bytes: Int
  public var piece: Data

  public init(
    state: State, end: WorkEnd? = nil, exitCode: Int? = nil, left: [String] = [], bytes: Int = 0,
    piece: Data = Data()
  ) {
    self.state = state
    self.end = end
    self.exitCode = exitCode
    self.left = left
    self.bytes = bytes
    self.piece = piece
  }

  var isPossible: Bool {
    left.count <= Self.mostLeft && left.allSatisfy { $0.utf16.count <= Self.nameLength }
      && (0...(1 << 50)).contains(bytes) && piece.count <= InsideSays.largestPiece
      && (exitCode.map { (0...255).contains($0) } ?? true)
  }
}

/// What the helper of the account for work is asked at `LinkPort.work`.
public enum WorkAsk: Codable, Equatable, Sendable {
  /// Before each program: ends those that are not named, takes away the folders of projects that are not named, and tries
  /// the walls once in each awakening.
  case begin(jobs: [String], projects: [String])
  /// One that is there already is not started again.
  case start(WorkOrder)
  case look(job: String, from: Int, most: Int)
  case say(job: String, data: Data, isLast: Bool)
  case end(job: String)
  /// While the owner has control everything there stands still.
  case freeze(Bool)
  /// What lies in the folder `out` of a project.
  case files(project: String)
  /// Opens a file of `out`. Then `InsideAsk.next` until the last piece.
  case open(project: String, name: String)
  /// A new file of `in`, in the place of one of the same name, or a vendor's program. Then `InsideAsk.piece`.
  case lay(project: String, name: String, bytes: Int, sha256: String, isProgram: Bool)
}

public enum WorkSays: Codable, Equatable, Sendable {
  /// `isClosed` false: a wall did not hold, so nothing is started.
  case ready(isClosed: Bool, jobs: [String])
  case seen(WorkSeen)

  func isAnswer(to ask: WorkAsk) -> Bool {
    switch (ask, self) {
    case (.begin(let asked, _), .ready(_, let jobs)): Set(jobs).isSubset(of: asked)
    case (.look(_, _, let most), .seen(let seen)): seen.isPossible && seen.piece.count <= most
    default: false
    }
  }
}
