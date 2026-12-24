// Asks macOS's own on-device language model which parts of a message are secrets. Reads JSON lines {"how","text"} from
// standard input and answers one JSON line {"text","ms"} for each. It downloads nothing and sends nothing.
// Build: swiftc -O -o read read.swift
import Foundation
import FoundationModels

struct Ask: Codable { let how: String; let text: String }
struct Answer: Codable { let text: String; let ms: Int; let failed: Bool }

guard case .available = SystemLanguageModel.default.availability else {
  FileHandle.standardError.write(Data("model not available: \(SystemLanguageModel.default.availability)\n".utf8))
  exit(2)
}
while let line = readLine() {
  guard let ask = try? JSONDecoder().decode(Ask.self, from: Data(line.utf8)) else { exit(1) }
  let started = Date()
  var text = ""
  var failed = false
  do {
    let session = LanguageModelSession(instructions: ask.how)
    text = try await session.respond(to: ask.text, options: GenerationOptions(samplingMode: .greedy, maximumResponseTokens: 200)).content
  } catch { failed = true } // A refusal or a full window: the message goes on as code left it.
  let answer = Answer(text: text, ms: Int(Date().timeIntervalSince(started) * 1000), failed: failed)
  print(String(decoding: try JSONEncoder().encode(answer), as: UTF8.self))
  fflush(stdout)
}
