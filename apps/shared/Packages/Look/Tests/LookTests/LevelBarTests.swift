import SwiftUI
import Testing

@testable import Look

@MainActor @Suite struct LevelBarTests {
  @Test func tappingTheVolumeHandleAtEitherEndKeepsTheVolume() {
    let bar = LevelBar(volume: 0, id: "volume") { _ in }
    let bottom = Size.House.level.height - Space.m
    #expect(bar.handleY(for: 0) == bottom)
    #expect(bar.handleY(for: 100) == Space.m)
    #expect(bar.pickedLevel(at: bottom) == 0)
    #expect(bar.pickedLevel(at: Space.m) == 100)
    #expect(bar.pickedLevel(at: Size.House.level.height) == 0)
    #expect(bar.pickedLevel(at: 0) == 100)
  }

  @Test func everyVolumeCanBePickedAtItsHandle() {
    let bar = LevelBar(volume: 50, id: "volume") { _ in }
    for volume in 0...100 {
      let y = bar.handleY(for: volume)
      #expect(bar.pickedLevel(at: y) == volume)
    }
  }

  @Test func brightnessAndCoversUseTheFullHeight() {
    let brightness = LevelBar(0, name: Text("Brightness"), id: "light") { _ in }
    let cover = LevelBar(0, name: Text("Open"), zero: "Closed", id: "cover") { _ in }
    for level in 0...100 {
      let y = Size.House.level.height * CGFloat(100 - level) / 100
      #expect(brightness.pickedLevel(at: y) == level)
      #expect(cover.pickedLevel(at: y) == level)
    }
  }
}
