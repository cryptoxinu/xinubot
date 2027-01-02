// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "Backup",
  platforms: [.macOS("27.0")],
  products: [.library(name: "Backup", targets: ["Backup"])],
  dependencies: [
    .package(path: "../HelperCore"), .package(path: "../Installations"),
    .package(path: "../../../shared/Packages/XinuProtocol"),
  ],
  targets: [
    .target(
      name: "Backup",
      dependencies: [
        .product(name: "HelperCore", package: "HelperCore"),
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
      ],
      path: "Sources"),
    .testTarget(
      name: "BackupTests",
      dependencies: [
        "Backup", .product(name: "HelperTestSupport", package: "HelperCore"),
        .product(name: "Installations", package: "Installations"),
      ],
      path: "Tests"),
  ]
)
