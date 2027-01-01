/// Words that were taken before the analyser was certain of them, found again at the beginning of what it says later: one
/// may be another word by then, and more may follow them.
struct SaidAgain: Equatable {
  /// So many of the words are those that were taken.
  let count: Int
  /// So many of those that were taken have come.
  let passed: Int

  init(_ words: [String], after taken: [String]) {
    // What it costs to turn the first `i` taken words into the first `k` words, one for each word that differs.
    var row = Array(0...words.count)
    // All that is here can be a part of what was taken, or all that was taken a part of what is here.
    var best = (cost: row[words.count], count: words.count, passed: 0)
    for (i, one) in taken.enumerated() {
      var next = [i + 1]
      for (k, word) in words.enumerated() {
        next.append(min(row[k] + (word == one ? 0 : 1), row[k + 1] + 1, next[k] + 1))
      }
      row = next
      if row[words.count] <= best.cost { best = (row[words.count], words.count, i + 1) }
    }
    for k in words.indices.reversed() where row[k] < best.cost {
      best = (row[k], k, taken.count)
    }
    (count, passed) = (best.count, best.passed)
  }
}
