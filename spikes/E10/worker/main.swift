import AppKit
import Darwin
import Foundation
import PDFKit

// e10 <operation> <folder>: works by <folder>/ask.json and writes into <folder>/out. One line of JSON tells the end and
// the cost. It starts no program, and names no app.

let answer = FileHandle(fileDescriptor: dup(1))
_ = dup2(2, 1)

func say(_ facts: [String: Any]) {
  let data = (try? JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys])) ?? Data()
  try? answer.write(contentsOf: data + Data([10]))
}

/// Of this process alone: seconds of the processor and the most memory it held.
func cost() -> [String: Any] {
  var use = rusage_info_v4()
  let got = withUnsafeMutablePointer(to: &use) { place in
    place.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
      proc_pid_rusage(getpid(), RUSAGE_INFO_V4, $0)
    }
  }
  var base = mach_timebase_info()
  mach_timebase_info(&base)
  let ticks = Double(use.ri_user_time + use.ri_system_time)
  return [
    "cpu": ticks * Double(base.numer) / Double(base.denom) / 1e9,
    "peak": got == 0 ? Double(use.ri_lifetime_max_phys_footprint) / 1_048_576 : -1,
  ]
}

func session() -> [String: Any] {
  let facts = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
  return [
    "session": !facts.isEmpty,
    "locked": facts["CGSSessionScreenIsLocked"] as? Bool ?? false,
    "onConsole": facts["kCGSSessionOnConsoleKey"] as? Bool ?? false,
  ]
}

struct Ask: Decodable {
  struct Turned: Decodable {
    var page: Int
    var turn: Int?
    var areas: [[Double]]?
  }
  var input: String?
  var pages: [Turned]?
  var dpi: Double?
  var edge: Double?
  /// Without the fields of a form.
  var bare: Bool?
  /// raw, png or jpeg.
  var form: String?
  var quality: Double?
  var name: String?
  var pictures: [String]?
  var sizes: [[Double]]?
  var languages: [String]?
  /// careful, processor or quick.
  var reader: String?
  var html: String?
  var open: Bool?
}

func work(_ operation: String, _ folder: String) throws -> [String: Any] {
  let ask = try JSONDecoder().decode(
    Ask.self, from: Data(contentsOf: URL(fileURLWithPath: folder + "/ask.json")))
  let out = folder + "/out/"
  func given(_ name: String?) throws -> String {
    guard let name, !name.contains("/") else { throw Fault("no such input") }
    return folder + "/" + name
  }
  func keep(_ facts: Any, _ name: String) throws {
    try JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys])
      .write(to: URL(fileURLWithPath: out + name))
  }
  switch operation {
  case "render":
    let file = try opened(try given(ask.input))
    var sizes: [[Int]] = []
    for (at, one) in (ask.pages ?? (1...max(1, file.pageCount)).map { Ask.Turned(page: $0) })
      .enumerated()
    {
      try autoreleasepool {
        guard let page = file.page(at: one.page - 1) else {
          throw Fault("there is no such page")
        }
        let size = seen(page)
        let scale =
          ask.edge.map { CGFloat($0) / max(size.width, size.height) }
          ?? CGFloat((ask.dpi ?? 72) / 72)
        let context = try drawn(
          page, scale: scale, turn: one.turn ?? 0, areas: one.areas ?? [], bare: ask.bare ?? false)
        sizes.append([context.width, context.height])
        let path = out + (ask.name ?? "p") + "-\(at + 1)"
        if ask.form == "png" || ask.form == "jpeg" {
          guard let image = context.makeImage() else { throw Fault("no picture") }
          try written(
            image, as: "public.\(ask.form ?? "png")", to: "\(path).\(ask.form ?? "png")",
            quality: ask.quality ?? 1)
        } else {
          try packed(context).write(to: URL(fileURLWithPath: path + ".raw"))
        }
      }
    }
    return ["sizes": sizes]
  case "read":
    try keep(reading(try opened(try given(ask.input))), (ask.name ?? "read") + ".json")
    return [:]
  case "recognise":
    var pages: [[[String: Any]]] = []
    for name in ask.pictures ?? [] {
      try autoreleasepool {
        pages.append(
          try recognised(
            try loadedPicture(try given(name)), languages: ask.languages ?? [],
            reader: ask.reader ?? "careful"))
      }
    }
    try keep(pages, (ask.name ?? "words") + ".json")
    return [:]
  case "languages": return ["languages": try languagesHere(reader: ask.reader ?? "careful")]
  case "rebuild":
    try rebuilt(
      try (ask.pictures ?? []).map { try given($0) }, ask.sizes ?? [],
      to: out + (ask.name ?? "rebuilt") + ".pdf")
    return [:]
  case "layer":
    // The framework's own way to put recognised words behind a scan, held against ours.
    let file = try opened(try given(ask.input))
    guard
      file.write(
        to: URL(fileURLWithPath: out + "layer.pdf"),
        withOptions: [PDFDocumentWriteOption.saveTextFromOCROption: true])
    else { throw Fault("the framework did not write it") }
    return [:]
  case "print":
    let html = try String(contentsOfFile: try given(ask.html), encoding: .utf8)
    let fault = MainActor.assumeIsolated {
      printing(
        html: html, to: URL(fileURLWithPath: out + (ask.name ?? "print") + ".pdf"),
        rules: URL(fileURLWithPath: out + "rules", isDirectory: true), isOpen: ask.open == true)
    }
    if let fault { throw fault }
    return [:]
  default: throw Fault("no such operation")
  }
}

let arguments = CommandLine.arguments
switch arguments.count > 1 ? arguments[1] : "" {
case "session":
  say(session())
case "lock":
  // Only for a machine that is thrown away. The system has no public call for it.
  typealias Lock = @convention(c) () -> Int32
  let place = "/System/Library/PrivateFrameworks/login.framework/Versions/Current/login"
  guard let library = dlopen(place, RTLD_NOW), let call = dlsym(library, "SACLockScreenImmediate")
  else {
    say(["fault": "no call to lock the screen"])
    exit(1)
  }
  say(["locked": Int(unsafeBitCast(call, to: Lock.self)())])
case let operation where arguments.count == 3:
  do {
    let facts = try work(operation, arguments[2])
    say(facts.merging(cost()) { a, _ in a })
  } catch {
    say(["fault": "\(error)"].merging(cost()) { a, _ in a })
    exit(1)
  }
default: exit(2)
}
