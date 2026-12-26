// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "Placer",
  platforms: [.macOS("27.0")],
  products: [.library(name: "Placer", targets: ["Placer"])],
  dependencies: [
    .package(path: "../HelperCore"), .package(path: "../../../shared/Packages/XinuProtocol"),
  ],
  targets: [
    .target(
      name: "Placer",
      dependencies: [
        .product(name: "HelperCore", package: "HelperCore"),
        .product(name: "XinuProtocol", package: "XinuProtocol"),
      ],
      path: "Sources"
    ),
    .testTarget(
      name: "PlacerTests",
      dependencies: ["Placer", .product(name: "HelperTestSupport", package: "HelperCore")],
      path: "Tests"),
  ]
)
