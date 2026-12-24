// Apple's own embeddings from a command: one JSON string a line on stdin, unit vectors as float32 on stdout.
// `swiftc -O embed.swift -o <out>`, then `<out> contextual|sentence`. Nothing is downloaded: without the system asset it
// ends with status 3.
import Foundation
import NaturalLanguage

func unit(_ v: [Double]) -> [Float] {
  let n = max(1e-12, v.reduce(0) { $0 + $1 * $1 }.squareRoot())
  return v.map { Float($0 / n) }
}
let mode = CommandLine.arguments.dropFirst().first ?? "contextual"
let started = Date()
var dimension = 0
var embed: (String) -> [Double]? = { _ in nil }
if mode == "sentence" {
  guard let e = NLEmbedding.sentenceEmbedding(for: .english) else { exit(3) }
  dimension = e.dimension
  embed = { e.vector(for: $0) }
} else {
  guard let e = NLContextualEmbedding(script: .latin) else { exit(3) }
  guard e.hasAvailableAssets else { exit(3) }
  do { try e.load() } catch { exit(4) }
  dimension = e.dimension
  embed = { text in
    guard let r = try? e.embeddingResult(for: text, language: nil) else { return nil }
    var sum = [Double](repeating: 0, count: e.dimension)
    var n = 0
    r.enumerateTokenVectors(in: text.startIndex..<text.endIndex) { v, _ in
      for i in 0..<v.count { sum[i] += v[i] }
      n += 1
      return true
    }
    return n == 0 ? nil : sum.map { $0 / Double(n) }
  }
}
FileHandle.standardError.write("dimension \(dimension) load_ms \(Int(Date().timeIntervalSince(started) * 1000))\n".data(using: .utf8)!)
while let line = readLine() {
  let text = (try? JSONDecoder().decode(String.self, from: Data(line.utf8))) ?? ""
  let v = unit(embed(text) ?? [Double](repeating: 0, count: dimension))
  v.withUnsafeBytes { FileHandle.standardOutput.write(Data($0)) }
}
