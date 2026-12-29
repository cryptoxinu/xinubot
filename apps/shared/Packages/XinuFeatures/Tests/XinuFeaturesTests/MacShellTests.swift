#if os(macOS)
  import AppKit
  import Look
  import SwiftUI
  import Testing
  import XinuDemo
  import XinuRooms

  @testable import XinuCards
  @testable import XinuFeatures

  @MainActor @Suite final class MacShellTests {
    private let desk = Desk()
    private var demo: Demo?

    private func shell(_ computer: Registration = .surface(ComputerSurface.self)) async throws
      -> MacShell
    {
      let (demo, workspace) = try await XinuFeaturesTests.open(.scene("mac.work"))
      self.demo = demo
      let stage = Stage(host: workspace, catalog: Catalog([computer]))
      desk.stage = stage
      desk.width = max(
        Size.Mac.smallestWindow.width, (Size.Mac.chat + Space.s + Size.panel).rounded(.up))
      desk.go(.inbox)
      desk.go(to: .surface(ComputerSurface.route("cmp_browser_personal")))
      return MacShell(
        workspace: workspace, stage: stage, roster: RosterModel(workspace: workspace),
        rooms: RoomsModel(host: workspace), desk: desk, jump: .constant(nil))
    }

    @Test func escapeClosesFloatingSearchThenThePanel() async throws {
      let shell = try await shell()
      desk.search()
      #expect(desk.sidebarFloats && desk.isSearching)
      shell.leave()
      #expect(!desk.sidebarFloats && !desk.isSearching && desk.panel != nil)
      shell.leave()
      #expect(desk.panel == nil)
    }

    @Test func searchKeepsAnOpenFloatingSidebarVisible() async throws {
      let shell = try await shell()
      desk.toggleSidebar()
      #expect(desk.sidebarFloats && !desk.isSearching)
      desk.search()
      #expect(desk.sidebarFloats && desk.isSearching)
      let asked = desk.searches
      desk.search()
      #expect(desk.sidebarFloats && desk.isSearching)
      #expect(desk.searches == asked + 1, "the field gets the keyboard again")
      shell.leave()
      #expect(!desk.sidebarFloats && !desk.isSearching && desk.panel != nil)
    }

    @Test func onlyVisibleSearchTakesAnEscape() async throws {
      let shell = try await shell()
      desk.width += Size.sidebar
      desk.search()
      #expect(!desk.sidebarFloats && desk.isSearching)
      shell.leave()
      #expect(!desk.isSearching && desk.panel != nil)
      desk.search()
      desk.toggleSidebar()
      shell.leave()
      #expect(!desk.isSearching && desk.panel == nil)
    }

    /// The computer gives up control on disappearance. Only closing the panel should do that.
    @Test func resizingAndTakingOverKeepTheSameComputer() async throws {
      var appearances = 0
      var departures = 0
      var width: CGFloat = 0
      let computer = Registration(
        entry: .surface(
          id: Desk.computer, ComputerSurface.place, isPage: true,
          { _, _ in
            AnyView(
              Color.clear
                .onAppear { appearances += 1 }
                .onDisappear { departures += 1 }
                .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 })
          }))
      let shell = try await shell(computer)
      let view = NSHostingView(rootView: shell.transaction { $0.disablesAnimations = true })
      view.sizingOptions = []
      let window = NSWindow(
        contentRect: NSRect(x: -9000, y: -9000, width: desk.width, height: 700),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.alphaValue = 0
      window.contentView = view
      window.orderFrontRegardless()
      defer { window.close() }

      func waitForWidth(_ expected: CGFloat) async throws {
        try await eventually("the panel reaches its new width") {
          view.layoutSubtreeIfNeeded()
          return width == expected
        }
      }
      try await waitForWidth(Size.panel)
      let wide = (desk.width + Size.sidebar).rounded(.up)
      let narrow = (Size.Mac.chat + Space.s + Size.Mac.computer - 1).rounded(.down)
      window.setContentSize(NSSize(width: narrow, height: 700))
      try await waitForWidth(narrow - 2 * Space.s)
      desk.fill(true)
      try await waitForWidth(narrow)
      window.setContentSize(NSSize(width: wide, height: 700))
      try await waitForWidth(wide)
      desk.closePanel()
      try await waitForWidth(Size.panel)
      #expect(appearances == 1 && departures == 0)
      desk.closePanel()
      try await eventually("closing the panel lets go of the computer") { departures == 1 }
    }
  }
#endif
