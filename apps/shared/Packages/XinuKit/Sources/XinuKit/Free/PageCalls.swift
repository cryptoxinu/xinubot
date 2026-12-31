import Foundation
import XinuProtocol

/// One rolling second, without a backlog. Codable accepts extra keys, so also require the exact shape of each call.
struct PageCalls {
  private var times: [ContinuousClock.Instant] = []
  var closings = 0

  mutating func take(_ data: Data, now: ContinuousClock.Instant = .now) -> FreeCall? {
    times.removeAll { $0.duration(to: now) >= .seconds(1) }
    guard times.count < 10 else { return nil }
    times.append(now)
    guard data.count <= 68 * 1024, let call = try? JSONDecoder().decode(FreeCall.self, from: data),
      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return nil }
    let keys = Set(object.keys)
    if let name = call.name, name.isEmpty || name.count > 40 { return nil }
    switch call.op {
    case .get: guard keys == ["op"] else { return nil }
    case .set:
      guard keys == ["op", "values"], let values = call.values, Self.encode(values) != nil else {
        return nil
      }
    case .act:
      guard keys == ["op", "name", "values"], call.name != nil, let values = call.values,
        Self.encode(values) != nil
      else { return nil }
    case .field, .link:
      guard keys == ["op", "name"], call.name != nil, closings < 3 else { return nil }
    case .size:
      guard keys == ["op", "height"], let height = call.height, (80...2000).contains(height) else {
        return nil
      }
    default: return nil
    }
    return call
  }

  static func encode(_ values: JSONObject) -> Data? {
    guard let data = try? JSONEncoder().encode(values), data.count <= 64 * 1024 else { return nil }
    return data
  }
}
