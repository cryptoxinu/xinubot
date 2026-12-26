import Darwin
import DocsAsk
import DocsWork
import Foundation
import XinuProtocol

// xinu-docs <step as JSON> <folder of the job> <folder of the step>: does one step of a job on files and ends. A file can be
// made to break whoever opens it, and Xinu Host holds the keys, so Xinu Host never opens one itself. It starts this in a
// sandbox. The status says how it went (`DocsEnd`), and nothing is written but files of the step.

let arguments = CommandLine.arguments
guard arguments.count == 4,
  let ask = try? JSONDecoder().decode(DocsStartParams.self, from: Data(arguments[1].utf8))
else { exit(DocsEnd.usage.rawValue) }
// Seconds of the processor. Whatever takes more was made to.
var room = rlimit(rlim_cur: 900, rlim_max: 900)
setrlimit(RLIMIT_CPU, &room)
do {
  let folder = { (path: String) in URL(filePath: path, directoryHint: .isDirectory) }
  try Step(ask, job: folder(arguments[2]), out: folder(arguments[3])).run()
  exit(DocsEnd.done.rawValue)
} catch let end as DocsEnd {
  exit(end.rawValue)
} catch {
  let isFull = (error as? CocoaError)?.code == .fileWriteOutOfSpace
  // Xinu Host reads nothing from here. It is for whoever runs the tool by hand.
  try? FileHandle.standardError.write(contentsOf: Data("xinu-docs: \(error)\n".utf8))
  exit(isFull ? DocsEnd.diskFull.rawValue : DocsEnd.broken.rawValue)
}
