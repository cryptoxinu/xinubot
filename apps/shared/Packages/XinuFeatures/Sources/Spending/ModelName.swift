/// The name of a model as its maker writes it: "claude-opus-5-6" is "Claude Opus 5.6". The daemon says it in the same way.
enum ModelName {
  static func words(_ id: String) -> String {
    let last = id.split(separator: "/").last.map(String.init) ?? id
    var words: [String] = []
    for part in last.split(whereSeparator: { "-_ ".contains($0) }).map(String.init) {
      let isNumber = part.count <= 2 && part.allSatisfy(\.isNumber)
      if isNumber, let before = words.last, before.last?.isNumber == true, before.count <= 4 {
        words[words.count - 1] = "\(before).\(part)"
      } else {
        words.append(part == "gpt" ? "GPT" : part.prefix(1).uppercased() + part.dropFirst())
      }
    }
    return words.isEmpty ? id : words.joined(separator: " ")
  }
}
