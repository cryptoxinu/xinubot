// swift-tools-version: 6.4
import PackageDescription

// The window that walks the owner through what macOS asks for itself. The module is not called like the package, as
// `HelperCore` has a protocol of that name.
let package = Package(
  name: "Permissions",
  platforms: [.macOS("27.0")],
  products: [.library(name: "PermissionGuide", targets: ["PermissionGuide"])],
  dependencies: [
    .package(path: "../HelperCore"), .package(path: "../../../shared/Packages/Look"),
  ],
  targets: [
    .target(
      name: "PermissionGuide",
      dependencies: [
        .product(name: "HelperCore", package: "HelperCore"),
        .product(name: "Look", package: "Look"),
      ],
      path: "Sources"),
    .testTarget(
      name: "PermissionGuideTests",
      dependencies: [
        "PermissionGuide", .product(name: "HelperTestSupport", package: "HelperCore"),
        .product(name: "Look", package: "Look"),
      ],
      path: "Tests",
      exclude: ["Pictures"]),
  ]
)
