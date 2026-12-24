// Q4. Asks macOS's own on-device model, as evals/vault-intake/apple/read.swift does, and adds the reason of a failure and
// the memory of this process. Reads JSON lines {"id","how","text"}, answers {"id","text","ms","why","mb"}.
// `reader --available` prints whether the model is there and ends. It changes no setting and downloads nothing.
import Foundation
import FoundationModels

struct Ask: Codable { let id: String; let how: String; let text: String }
struct Answer: Codable { let id: String; let text: String; let ms: Int; let why: String?; let mb: Int }

func footprint() -> Int {
  var info = rusage_info_current()
  let ok = withUnsafeMutablePointer(to: &info) {
    $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(getpid(), RUSAGE_INFO_CURRENT, $0) }
  }
  return ok == 0 ? Int(info.ri_phys_footprint / 1_000_000) : -1
}

let model = SystemLanguageModel.default
let version = ProcessInfo.processInfo.operatingSystemVersion
FileHandle.standardError.write(
  Data("macOS \(version.majorVersion).\(version.minorVersion); on-device model: \(model.availability); at rest \(footprint()) MB\n".utf8))
guard case .available = model.availability else { exit(2) }
if CommandLine.arguments.contains("--available") { exit(0) }

while let line = readLine() {
  let ask = try JSONDecoder().decode(Ask.self, from: Data(line.utf8))
  let started = ContinuousClock.now
  var text = ""
  var why: String?
  do {
    let session = LanguageModelSession(instructions: ask.how)
    text = try await session.respond(to: ask.text, options: GenerationOptions(samplingMode: .greedy, maximumResponseTokens: 200)).content
  } catch {
    // The name of the case alone: the rest can quote the message.
    why = String(String(describing: error).prefix { $0.isLetter || $0 == "." })
  }
  let d = (ContinuousClock.now - started).components
  let ms = Int(d.seconds) * 1000 + Int(d.attoseconds / 1_000_000_000_000_000)
  print(String(decoding: try JSONEncoder().encode(Answer(id: ask.id, text: text, ms: ms, why: why, mb: footprint())), as: UTF8.self))
  fflush(stdout)
}
