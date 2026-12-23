import Foundation
import XinuProtocol

/// A file under `proto/`, shared with the tests in TypeScript.
func protoFile<T: Decodable>(_ path: String, as type: T.Type) throws -> T {
  var root = URL(filePath: #filePath)
  for _ in 0..<7 { root.deleteLastPathComponent() }
  let data = try Data(contentsOf: root.appending(path: "proto/\(path)"))
  return try JSONDecoder().decode(T.self, from: data)
}

struct Fixture: Decodable {
  let type: String
  let value: JSONValue
}

func json(_ value: some Encodable) throws -> JSONValue {
  try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
}

func decode<T: Decodable>(_ type: T.Type, _ value: JSONValue) throws -> T {
  try JSONDecoder().decode(T.self, from: JSONEncoder().encode(value))
}
