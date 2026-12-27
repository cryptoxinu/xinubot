import Foundation
import Testing
import XinuProtocol

@testable import XinuStore

/// The events of the vault change both the chip in a talk and the rows of the vault on this device.
@Suite(.timeLimit(.minutes(2))) struct VaultRowTests {
  private func item(_ id: String) -> VaultItem {
    VaultItem(
      id: id, space: "personal", kind: .note, title: "Note", hint: VaultHint(), fields: [],
      places: [], everyBot: true, bots: [], version: 1, choice: .ask, count: 0,
      isProvisional: false, uses: 0, createdAt: 1, updatedAt: 1)
  }
  private func sealed(_ id: String) -> VaultEnvelopeAnswer {
    VaultEnvelopeAnswer(
      envelope: VaultEnvelope(
        installation: "here", item: id, version: 1, space: "personal", kind: .note, fields: [],
        sealed: "c2VhbGVk"),
      ownerPub: "cHVi", ownerWrap: "d3JhcA")
  }

  @Test func anItemThatIsRemovedLeavesThisDeviceWithItsSealedForm() async throws {
    let store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
    try await store.replaceVault(
      VaultItemsAnswer(items: [item("itm_1"), item("itm_2")], setUp: true, opens: true))
    try await store.keepOffline(sealed("itm_1"))
    try await store.keepOffline(sealed("itm_2"))
    let before = try await store.vault()
    #expect(before.kept == ["itm_1", "itm_2"])

    let chip = VaultChip(item: "itm_2", kind: .note, title: "Garden", hint: VaultHint())
    try await store.apply([
      event(1, .vaultChanged(VaultChanged(chip: chip, version: 2)), in: nil),
      event(2, .vaultRemoved(VaultRemoved(item: "itm_1", why: .forgotten)), in: nil),
      event(3, .vaultSaved(VaultSaved(chip: chip, version: 2, how: .new)), in: nil),
    ])
    let after = try await store.vault()
    #expect(after.items.map(\.id) == ["itm_2"])
    #expect(after.kept == ["itm_2"])
    #expect(try await store.kept("itm_1") == nil)
    // An open item reads itself again with each of them.
    #expect(after.changes == before.changes + 3)
  }
}
