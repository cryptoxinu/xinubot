import Foundation
import XinuProtocol

/// A refusal with one of the stable codes. Its message is written by us and never holds content or a secret.
public struct HelperFailure: Error, Equatable, Sendable {
  public let code: ErrorCode
  public let message: String
  public let details: JSONObject?
  /// The channel ends after this answer has gone out.
  public let endsChannel: Bool

  public init(
    _ code: ErrorCode, _ message: String, details: JSONObject? = nil, endsChannel: Bool = false
  ) {
    self.code = code
    self.message = message
    self.details = details
    self.endsChannel = endsChannel
  }

  var body: ErrorBody {
    ErrorBody(code: code, message: message, retryable: code == .timeout, details: details)
  }
}

public func jsonValue(_ value: some Encodable) throws -> JSONValue {
  try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
}

public func fromJSON<T: Decodable>(_ type: T.Type, _ value: JSONValue) throws -> T {
  do {
    return try JSONDecoder().decode(T.self, from: JSONEncoder().encode(value))
  } catch {
    throw HelperFailure(.invalidArgument, "a value of another form")
  }
}
