import DocsAsk
import Foundation
import XinuProtocol

/// One step on files of a job: where they are, where what is made goes, and how many pages are ready.
public struct Step: Sendable {
  public let ask: DocsStartParams
  let job: URL
  let out: URL
  private let count: FileHandle

  public init(_ ask: DocsStartParams, job: URL, out: URL) throws {
    (self.ask, self.job, self.out) = (ask, job, out)
    let place = out.appending(path: docsCount)
    try Data().write(to: place)
    count = try FileHandle(forWritingTo: place)
  }

  public func run() throws {
    switch ask.op {
    case .render: try render(self)
    case .read: try read(self)
    case .ocr: try recognise(self)
    case .print: try MainActor.assumeIsolated { try printed(self) }
    case .unknown: throw DocsEnd.usage
    }
  }

  func file(_ at: Int) throws -> URL {
    guard ask.files.indices.contains(at) else { throw DocsEnd.usage }
    return job.appending(path: ask.files[at])
  }
  /// One page more is ready.
  func ready() throws { try count.write(contentsOf: Data([1])) }
  func keep(_ facts: some Encodable, as name: String) throws {
    try JSONEncoder().encode(facts).write(to: out.appending(path: name))
  }
}
