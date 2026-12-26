import Testing
import XinuProtocol

@testable import XinuStore

@Suite struct PermissionsRowTests {
  @Test func theLastListIsKeptAndGoesWithEverythingElse() async throws {
    let store = try Store(.memory, of: "one")
    #expect(try await store.permissions() == nil)
    try await store.keepPermissions(.array([.string("first")]))
    try await store.keepPermissions(.array([.string("second")]))
    #expect(try await store.permissions() == .array([.string("second")]))
    try await store.erase()
    #expect(try await store.permissions() == nil)
  }
}
