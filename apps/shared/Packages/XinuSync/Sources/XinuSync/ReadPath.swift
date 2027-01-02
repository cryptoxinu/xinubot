import Foundation

/// A path with its query, as the daemon reads it.
public enum ReadPath {
  /// A field without a value is left out.
  public static func path(_ path: String, _ query: KeyValuePairs<String, String?>) -> String {
    var parts = URLComponents()
    parts.path = path
    let items = query.compactMap { name, value in value.map { URLQueryItem(name: name, value: $0) }
    }
    if !items.isEmpty { parts.queryItems = items }
    // A plus sign in a query is read as a space.
    parts.percentEncodedQuery = parts.percentEncodedQuery?.replacing("+", with: "%2B")
    return parts.string ?? path
  }
}
