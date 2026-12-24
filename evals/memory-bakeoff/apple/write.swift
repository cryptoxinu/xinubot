// Runs macOS's own on-device language model over JSON lines {"how","text","most"} from standard input and answers one JSON
// line {"text","ms"} for each. It downloads nothing and sends nothing. Build: swiftc -O -o write write.swift
import Foundation
import FoundationModels

struct Ask: Codable { let how: String; let text: String; let most: Int }
struct Answer: Codable { let text: String; let ms: Int }

guard case .available = SystemLanguageModel.default.availability else {
  FileHandle.standardError.write(Data("model not available: \(SystemLanguageModel.default.availability)\n".utf8))
  exit(2)
}
while let line = readLine() {
  guard let ask = try? JSONDecoder().decode(Ask.self, from: Data(line.utf8)) else { exit(1) }
  let started = Date()
  var text = ""
  do {
    let session = LanguageModelSession(instructions: ask.how)
    text = try await session.respond(to: ask.text, options: GenerationOptions(samplingMode: .greedy, maximumResponseTokens: ask.most)).content
  } catch { text = "" } // A refusal or a full window counts as nothing written.
  let answer = Answer(text: text, ms: Int(Date().timeIntervalSince(started) * 1000))
  print(String(decoding: try JSONEncoder().encode(answer), as: UTF8.self))
  fflush(stdout)
}
