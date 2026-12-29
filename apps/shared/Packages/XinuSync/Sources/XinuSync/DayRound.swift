import Foundation
import XinuCompat
import XinuProtocol

extension Daemon: DayReporting {
  func reportDay(_ report: DayReport) async throws -> DayOrders {
    let path = "/today/device"
    let answer = try await send("POST", path, bytes(report, for: "POST", path))
    return try JSONDecoder().decode(DayOrders.self, from: answer)
  }
}
