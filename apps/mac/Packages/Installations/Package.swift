// swift-tools-version: 6.0
import PackageDescription

// Nothing of macOS alone is needed to build the rules, so their tests run on any computer. What asks macOS itself stands
// in `Host/System…` and is left out elsewhere.
let package = Package(
  name: "Installations",
  platforms: [.macOS("27.0")],
  products: [.library(name: "Installations", targets: ["Installations"])],
  targets: [
    .target(name: "Installations", path: "Sources"),
    .testTarget(name: "InstallationsTests", dependencies: ["Installations"], path: "Tests"),
  ]
)
