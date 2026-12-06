import Cocoa
import Foundation
import UniformTypeIdentifiers

@objc(ShareViewController)
final class ShareViewController: NSViewController {
  private var didRun = false

  override func loadView() {
    self.view = NSView(frame: NSRect(x: 0, y: 0, width: 1, height: 1))
  }

  override func viewDidAppear() {
    super.viewDidAppear()
    guard !didRun else { return }
    didRun = true
    handleShareItems()
  }

  private func makeStagingRoot() -> URL {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(
      "3pace-share",
      isDirectory: true
    )
    try? FileManager.default.createDirectory(
      at: root,
      withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700]
    )
    return root
  }

  private func pruneStaleStagingDirs(in root: URL) {
    let cutoff = Date().addingTimeInterval(-24 * 60 * 60)
    guard let entries = try? FileManager.default.contentsOfDirectory(
      at: root,
      includingPropertiesForKeys: [.contentModificationDateKey],
      options: [.skipsHiddenFiles]
    ) else {
      return
    }
    for entry in entries {
      if let values = try? entry.resourceValues(forKeys: [.contentModificationDateKey]),
         let modified = values.contentModificationDate,
         modified < cutoff {
        try? FileManager.default.removeItem(at: entry)
      }
    }
  }

  private func sanitizedFilename(_ raw: String, fallback: String) -> String {
    let cleaned = raw
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "\0", with: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return cleaned.isEmpty ? fallback : cleaned
  }

  private func stageFile(from sourceURL: URL, root: URL) -> String? {
    let didAccess = sourceURL.startAccessingSecurityScopedResource()
    defer {
      if didAccess {
        sourceURL.stopAccessingSecurityScopedResource()
      }
    }

    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: sourceURL.path, isDirectory: &isDir),
          !isDir.boolValue else {
      return nil
    }

    let subdir = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    do {
      try FileManager.default.createDirectory(
        at: subdir,
        withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o700]
      )
      let name = sanitizedFilename(sourceURL.lastPathComponent, fallback: "shared-file")
      let destURL = subdir.appendingPathComponent(name, isDirectory: false)
      try FileManager.default.copyItem(at: sourceURL, to: destURL)
      return destURL.path
    } catch {
      return nil
    }
  }

  private func stageImageData(_ data: Data, filename: String, root: URL) -> String? {
    let subdir = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    do {
      try FileManager.default.createDirectory(
        at: subdir,
        withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o700]
      )
      let destURL = subdir.appendingPathComponent(
        sanitizedFilename(filename, fallback: "shared-image.png"),
        isDirectory: false
      )
      try data.write(to: destURL, options: .atomic)
      return destURL.path
    } catch {
      return nil
    }
  }

  private func pngData(from image: NSImage) -> Data? {
    guard let tiff = image.tiffRepresentation,
          let rep = NSBitmapImageRep(data: tiff) else {
      return nil
    }
    return rep.representation(using: .png, properties: [:])
  }

  private func extractURL(from item: NSSecureCoding?) -> URL? {
    if let url = item as? URL {
      return url
    }
    if let nsurl = item as? NSURL {
      return nsurl as URL
    }
    if let data = item as? Data {
      if let url = URL(dataRepresentation: data, relativeTo: nil) {
        return url
      }
      if let str = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
         !str.isEmpty {
        return URL(string: str)
      }
    }
    if let str = item as? String {
      let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
      if !trimmed.isEmpty {
        return URL(string: trimmed)
      }
    }
    return nil
  }

  private func handleShareItems() {
    guard let extensionContext = self.extensionContext else { return }
    let inputItems = (extensionContext.inputItems as? [NSExtensionItem]) ?? []
    let stagingRoot = makeStagingRoot()
    pruneStaleStagingDirs(in: stagingRoot)

    let group = DispatchGroup()
    let lockQueue = DispatchQueue(label: "io.3pace.desktop.share.collect")
    var collectedFiles: [String] = []
    var collectedUrls: [String] = []
    var collectedTexts: [String] = []

    let fileTypeId = UTType.fileURL.identifier
    let imageTypeId = UTType.image.identifier
    let urlTypeId = UTType.url.identifier
    let textTypeId = UTType.plainText.identifier

    var fallbackTexts: [String] = []

    for item in inputItems {
      if let contentText = item.attributedContentText?.string.trimmingCharacters(in: .whitespacesAndNewlines),
         !contentText.isEmpty {
        fallbackTexts.append(contentText)
      }

      let attachments = item.attachments ?? []
      for provider in attachments {
        if provider.hasItemConformingToTypeIdentifier(fileTypeId) {
          group.enter()
          provider.loadItem(forTypeIdentifier: fileTypeId, options: nil) { [weak self] loaded, _ in
            defer { group.leave() }
            guard let self else { return }
            guard let url = self.extractURL(from: loaded), url.isFileURL else { return }
            if let stagedPath = self.stageFile(from: url, root: stagingRoot) {
              lockQueue.sync {
                if !collectedFiles.contains(stagedPath) {
                  collectedFiles.append(stagedPath)
                }
              }
            }
          }
        } else if provider.hasItemConformingToTypeIdentifier(imageTypeId) {
          group.enter()
          provider.loadItem(forTypeIdentifier: imageTypeId, options: nil) { [weak self] loaded, _ in
            defer { group.leave() }
            guard let self else { return }
            var stagedPath: String?
            if let url = self.extractURL(from: loaded), url.isFileURL {
              stagedPath = self.stageFile(from: url, root: stagingRoot)
            } else if let image = loaded as? NSImage, let png = self.pngData(from: image) {
              stagedPath = self.stageImageData(png, filename: "shared-image.png", root: stagingRoot)
            } else if let data = loaded as? Data {
              if let image = NSImage(data: data), let png = self.pngData(from: image) {
                stagedPath = self.stageImageData(png, filename: "shared-image.png", root: stagingRoot)
              } else {
                stagedPath = self.stageImageData(data, filename: "shared-image.png", root: stagingRoot)
              }
            }
            if let stagedPath {
              lockQueue.sync {
                if !collectedFiles.contains(stagedPath) {
                  collectedFiles.append(stagedPath)
                }
              }
            }
          }
        } else if provider.hasItemConformingToTypeIdentifier(urlTypeId) {
          group.enter()
          provider.loadItem(forTypeIdentifier: urlTypeId, options: nil) { [weak self] loaded, _ in
            defer { group.leave() }
            guard let self else { return }
            guard let url = self.extractURL(from: loaded) else { return }
            if url.isFileURL {
              if let stagedPath = self.stageFile(from: url, root: stagingRoot) {
                lockQueue.sync {
                  if !collectedFiles.contains(stagedPath) {
                    collectedFiles.append(stagedPath)
                  }
                }
              }
            } else {
              let urlStr = url.absoluteString.trimmingCharacters(in: .whitespacesAndNewlines)
              if !urlStr.isEmpty {
                lockQueue.sync {
                  if !collectedUrls.contains(urlStr) {
                    collectedUrls.append(urlStr)
                  }
                }
              }
            }
          }
        } else if provider.hasItemConformingToTypeIdentifier(textTypeId) {
          group.enter()
          provider.loadItem(forTypeIdentifier: textTypeId, options: nil) { loaded, _ in
            defer { group.leave() }
            var text: String?
            if let str = loaded as? String {
              text = str
            } else if let data = loaded as? Data {
              text = String(data: data, encoding: .utf8)
            }
            let trimmed = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
              lockQueue.sync {
                collectedTexts.append(trimmed)
              }
            }
          }
        }
      }
    }

    group.notify(queue: .main) { [weak self] in
      guard let self else { return }
      var queryItems: [URLQueryItem] = []

      for filePath in collectedFiles.prefix(20) {
        queryItems.append(URLQueryItem(name: "file", value: filePath))
      }

      if let firstUrl = collectedUrls.first {
        queryItems.append(URLQueryItem(name: "url", value: firstUrl))
      }

      let textsToUse = collectedTexts.isEmpty ? fallbackTexts : collectedTexts
      if !textsToUse.isEmpty {
        let joined = textsToUse.joined(separator: "\n")
        let truncated = joined.count > 4000 ? String(joined.prefix(4000)) : joined
        queryItems.append(URLQueryItem(name: "text", value: truncated))
      }

      if !queryItems.isEmpty {
        var components = URLComponents()
        components.scheme = "threepace"
        components.host = "share"
        components.queryItems = queryItems
        if let targetURL = components.url {
          NSWorkspace.shared.open(targetURL)
        }
      }

      self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
  }
}
