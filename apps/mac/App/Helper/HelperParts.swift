import Foundation
import HelperCore
import XinuProtocol
import XinuSync

/// All that the bot of another Mac may ask of this one, each part with a switch of its own at this Mac (R-683, R-730).
struct HelperParts: HelperWork {
  let house: HouseWork
  /// Nil while this version lends nothing.
  let lent: LentWork?

  func began(_ line: HelperLine) async {
    await lent?.began(line)
    await house.began(line)
  }

  func answer(
    _ method: HelperMethod, _ params: JSONValue
  ) async -> Result<JSONValue, HelperRefusal> {
    guard let lent else { return await house.answer(method, params) }
    if method == .nodeCapabilities {
      let all = NodeCapabilities(namespaces: [house.can] + (await lent.can))
      guard let value = try? jsonValue(all) else {
        return .failure(.init(.toolFailed, "that did not work"))
      }
      return .success(value)
    }
    return LentWork.knows(method)
      ? await lent.answer(method, params) : await house.answer(method, params)
  }

  func hears(_ method: HelperMethod, _ params: JSONValue) async {
    await house.hears(method, params)
  }
  func network() async -> NetworkSeen { await house.network() }
  func ended() async {
    await lent?.ended()
    await house.ended()
  }
  func receiveTrust(_ body: Data, host: String) async throws {
    try await house.receiveTrust(body, host: host)
  }
  func forget() async throws {
    await lent?.ended()
    try await house.forget()
  }
}
