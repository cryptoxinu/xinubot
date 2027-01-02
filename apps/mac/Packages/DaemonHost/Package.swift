// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "DaemonHost",
  platforms: [.macOS("27.0")],
  products: [.library(name: "DaemonHost", targets: ["DaemonHost"])],
  dependencies: [
    .package(path: "../HelperCore"), .package(path: "../OwnMac"),
    .package(path: "../Installations"),
    .package(path: "../Placer"),
    .package(path: "../../../shared/Packages/XinuProtocol"),
    .package(path: "../../../shared/Packages/XinuLink"),
  ],
  targets: [
    .target(
      name: "DaemonHost",
      dependencies: [
        .product(name: "HelperCore", package: "HelperCore"),
        .product(name: "Installations", package: "Installations"),
        .product(name: "LinkCore", package: "XinuLink"),
        .product(name: "MacCore", package: "OwnMac"),
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
      ],
      path: "Sources"),
    .testTarget(
      name: "DaemonHostTests",
      dependencies: [
        "DaemonHost", .product(name: "HelperTestSupport", package: "HelperCore"),
        .product(name: "Installations", package: "Installations"),
        .product(name: "Placer", package: "Placer"),
        .product(name: "LinkCore", package: "XinuLink"),
        .product(name: "MacCore", package: "OwnMac"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
      ],
      path: "Tests"),
  ]
)
