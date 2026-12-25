// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "DaemonHost",
  platforms: [.macOS("27.0")],
  products: [.library(name: "DaemonHost", targets: ["DaemonHost"])],
  dependencies: [
    .package(path: "../HelperCore"), .package(path: "../Placer"),
    .package(path: "../../../shared/Packages/XinuProtocol"),
  ],
  targets: [
    .target(
      name: "DaemonHost",
      dependencies: [
        .product(name: "HelperCore", package: "HelperCore"),
        .product(name: "XinuProtocol", package: "XinuProtocol"),
      ],
      path: "Sources"),
    .testTarget(
      name: "DaemonHostTests",
      dependencies: [
        "DaemonHost", .product(name: "HelperTestSupport", package: "HelperCore"),
        .product(name: "Placer", package: "Placer"),
      ],
      path: "Tests"),
  ]
)
