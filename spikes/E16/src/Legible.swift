import Foundation
import ImageIO
import Vision

// Reads each picture of question 1 and says how much of the words in each size came through.
// swiftc -O Legible.swift -o legible && ./legible <folder>

struct Block: Decodable {
  let size: Int
  let lines: [String]
}

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
let blocks = try JSONDecoder().decode(
  [Block].self, from: Data(contentsOf: folder.appending(path: "words.json")))
let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
  .filter { $0.pathExtension == "jpg" }.sorted { $0.lastPathComponent < $1.lastPathComponent }

// A virtual Mac may have no GPU for Vision. Decode the synthetic JPEG separately so a bad
// fixture and an unavailable recognition device do not look like the same measurement.
func recognize(_ file: URL) throws -> [String] {
  guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else { throw CocoaError(.fileReadCorruptFile) }
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  request.minimumTextHeight = 0
  request.usesCPUOnly = true
  try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
}

var failed = files.isEmpty
for file in files {
  let read: [String]
  do {
    read = try recognize(file)
  } catch {
    FileHandle.standardError.write(Data("legible \(file.lastPathComponent) failed: \(error)\n".utf8))
    failed = true
    continue
  }
  var said: [String] = []
  for block in blocks {
    // A word counts when it stands in the line that was read best for its own line.
    var right = 0
    var all = 0
    for line in block.lines {
      let words = line.split(separator: " ").map(String.init)
      let best = read.map { got in
        let there = Set(got.split(separator: " ").map(String.init))
        return words.filter { there.contains($0) }.count
      }.max()
      right += best ?? 0
      all += words.count
    }
    said.append("\(block.size)px=\(right * 100 / max(all, 1))%")
  }
  print("legible", file.deletingPathExtension().lastPathComponent, said.joined(separator: " "))
}
if files.isEmpty { FileHandle.standardError.write(Data("legible: no JPEG fixtures\n".utf8)) }
if failed { exit(1) }
