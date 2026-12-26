import Foundation
import XinuProtocol

/// Every number of a view goes through here before the kit works with it. A bot can send any, and no number may end the
/// app: a view is kept on the device and would end it again each time it is opened.
extension Rules {
  /// The largest number that a view can hold, on either side of zero.
  static let most = Amount.most
  private static let mostDecimals = 6
  /// More steps than any finger can tell apart.
  private static let mostSteps = 1e6

  static func sound(_ n: Double) -> Double { n.isNaN ? 0 : min(max(n, -most), most) }

  /// The one way from a number of a view to a whole one.
  static func whole(_ n: Double) -> Int { Int(sound(n)) }

  static func sound(_ value: JSONValue) -> JSONValue {
    switch value {
    case .number(let n): JSONValue(sound(n))
    case .integer(let n) where abs(Double(n)) > most: JSONValue(sound(Double(n)))
    default: value
    }
  }

  fileprivate static func sound(_ cells: JSONObject) -> JSONObject { cells.mapValues(sound) }

  fileprivate static func sound(_ value: Value) -> Value {
    switch value {
    case .number(let n): return .number(sound(n))
    case .worked(var worked):
      if case .number(let n) = worked.result { worked.result = .number(sound(n)) }
      worked.total = worked.total.map(sound)
      return .worked(worked)
    case .text, .unknown: return value
    }
  }

  fileprivate static func sound(_ block: Block) -> Block {
    switch block {
    case .stat(var b):
      (b.value, b.note) = (sound(b.value), b.note.map(sound))
      (b.change, b.goal) = (b.change.map(sound), b.goal.map(sound))
      return .stat(b)
    case .chart(var b):
      for i in b.series.indices {
        b.series[i].values = b.series[i].values?.map { $0.value.map { .value(sound($0)) } ?? .null }
      }
      b.goal = b.goal.map(sound)
      return .chart(b)
    case .list(var b):
      for i in b.rows.indices {
        b.rows[i].end = b.rows[i].end.map(sound)
        b.rows[i].endNote = b.rows[i].endNote.map(sound)
        b.rows[i].spark = b.rows[i].spark?.map(sound)
        b.rows[i].cells = b.rows[i].cells.map(sound)
      }
      return .list(b)
    case .table(var b):
      b.columns = b.columns.map { column in
        var column = column
        column.decimals = column.decimals.map { min(max($0, 0), mostDecimals) }
        column.parts = column.parts?.map { part in
          var part = part
          part.weight = part.weight.map(sound)
          return part
        }
        return column
      }
      for i in b.rows.indices { b.rows[i].cells = sound(b.rows[i].cells) }
      return .table(b)
    case .calendar(var b):
      b.values = b.values?.map { day in
        var day = day
        day.value = sound(day.value)
        return day
      }
      b.max = b.max.map(sound)
      return .calendar(b)
    case .slider(var b):
      (b.min, b.max, b.value) = (sound(b.min), sound(b.max), sound(b.value))
      b.step = b.step.flatMap { $0 > 0 && (b.max - b.min) / $0 <= mostSteps ? sound($0) : nil }
      return .slider(b)
    case .stepper(var b):
      b.value = whole(Double(b.value))
      b.min = b.min.map { whole(Double($0)) }
      b.max = b.max.map { whole(Double($0)) }
      return .stepper(b)
    default: return block
    }
  }
}

extension KitView {
  /// The same with numbers that can be worked with.
  var sound: KitView {
    var view = self
    view.rev = min(max(rev, 0), Int(Int32.max))
    view.asOf = asOf.map { min(max($0, 0), Millis(Rules.most)) }
    view.blocks = blocks.map(Rules.sound)
    view.aside = aside.map(Rules.sound)
    return view
  }
}
