// swift-tools-version: 6.4
import PackageDescription

// The app's mark and its colour. Only the signing sheet and the row that points to it link this; `PackageGraphTests`
// fails when anything that draws for a bot can reach it.
let package = Package(
  name: "XinuSeal",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [.library(name: "XinuSeal", targets: ["XinuSeal"])],
  dependencies: [.package(path: "../Look"), .package(path: "../XinuPlatform")],
  targets: [
    .target(
      name: "XinuSeal",
      dependencies: ["Look", .product(name: "XinuCompat", package: "XinuPlatform")]),
    .testTarget(name: "XinuSealTests", dependencies: ["XinuSeal", "Look"]),
  ],
  swiftLanguageModes: [.v6])
