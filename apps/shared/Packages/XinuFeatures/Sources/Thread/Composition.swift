import Foundation
import XinuCompat
import XinuProtocol

/// SwiftUI has a type of the same name.
typealias TextSpan = XinuProtocol.TextRange

/// Moves the pasted and quoted spans of a text along with every change. All counts are UTF-16 units.
enum Composition {
  static func apply(_ change: TextChange, to ranges: [TextSpan]) -> [TextSpan] {
    let start = change.range.location
    let end = start + change.range.length
    let length = change.replacement.utf16.count
    let shift = length - change.range.length
    var result: [TextSpan] = []
    for range in ranges {
      if range.end <= start {
        result.append(range)
      } else if range.start >= end {
        result.append(
          TextSpan(start: range.start + shift, end: range.end + shift, kind: range.kind))
      } else {
        // The change cuts into the span. What is left on each side stays what it was.
        if range.start < start {
          result.append(TextSpan(start: range.start, end: start, kind: range.kind))
        }
        if range.end > end {
          result.append(TextSpan(start: start + length, end: range.end + shift, kind: range.kind))
        }
      }
    }
    if change.isPasted, length > 0 {
      result.append(TextSpan(start: start, end: start + length, kind: .pasted))
    }
    return joined(result)
  }

  /// Neighbours of one kind become one span.
  private static func joined(_ ranges: [TextSpan]) -> [TextSpan] {
    ranges.sorted { $0.start < $1.start }.reduce(into: []) { result, range in
      if let last = result.last, last.kind == range.kind, last.end >= range.start {
        result[result.count - 1].end = max(last.end, range.end)
      } else {
        result.append(range)
      }
    }
  }

  /// What the text of another device holds, in words and by the names of its files.
  static func offered(_ text: UnsentText) -> String {
    let words = text.text.trimmingCharacters(in: .whitespacesAndNewlines)
    let files = text.attachments.map(\.name).joined(separator: ", ")
    return [words, files].filter { !$0.isEmpty }.joined(separator: "\n")
  }

  static func moved(_ ranges: [TextSpan], by lead: String) -> [TextSpan] {
    let offset = lead.utf16.count
    return ranges.map { TextSpan(start: $0.start + offset, end: $0.end + offset, kind: $0.kind) }
  }

  /// With the task in front that the words change, as a person would say it.
  static func addressed(
    _ text: String, _ ranges: [TextSpan], to task: String?
  ) -> (String, [TextSpan]) {
    guard let task, !text.isEmpty else { return (text, ranges) }
    let lead = "\(TaskWords.changes(task)): "
    return (lead + text, moved(ranges, by: lead))
  }

  /// Without the empty space around the text, and with the spans moved to fit.
  static func trimmed(_ text: String, _ ranges: [TextSpan]) -> (String, [TextSpan]) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, let found = text.range(of: trimmed) else { return ("", []) }
    let offset = text[..<found.lowerBound].utf16.count
    let length = trimmed.utf16.count
    let moved = ranges.compactMap { range -> TextSpan? in
      let start = max(range.start - offset, 0)
      let end = min(range.end - offset, length)
      return start < end ? TextSpan(start: start, end: end, kind: range.kind) : nil
    }
    return (trimmed, moved)
  }
}
