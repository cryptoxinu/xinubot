import Testing

@testable import XinuCards
@testable import XinuFeatures

/// What the compiler does not say to somebody who follows the recipe for a page in docs/MAINTAIN.md.
@MainActor @Suite struct GuideTests {
  @Test func aPageIsThereOnceItIsInTheList() async throws {
    let (_, workspace) = try await open()
    let route = SurfaceRoute(surface: DaysSurface.id)
    func screen(_ list: [Registration]) -> Any? {
      let catalog = Catalog(list)
      return catalog.screen(route, Stage(host: workspace, catalog: catalog))
    }
    #expect(screen(registrations) == nil)
    #expect(screen(registrations + [.surface(DaysSurface.self)]) != nil)
  }
}
