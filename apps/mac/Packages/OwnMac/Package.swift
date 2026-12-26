// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "OwnMac",
  platforms: [.macOS("27.0")],
  products: [.library(name: "OwnMac", targets: ["OwnMac"])],
  dependencies: [.package(path: "../HelperCore")],
  targets: [
    .target(
      name: "OwnMac", dependencies: [.product(name: "HelperCore", package: "HelperCore")],
      path: "Sources"),
    .testTarget(
      name: "OwnMacTests",
      dependencies: ["OwnMac", .product(name: "HelperTestSupport", package: "HelperCore")],
      path: "Tests"),
  ]
)
