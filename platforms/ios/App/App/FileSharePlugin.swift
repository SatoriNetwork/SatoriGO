import UIKit
import Capacitor

/// Saving a file from the wallet (the encrypted backup, the transactions CSV).
/// A web view cannot download a file, so the page hands the text here, and
/// this writes it to a temporary file and opens the share sheet, where the user
/// picks Save to Files, AirDrop or another app. The temporary file is deleted
/// when the sheet closes.
@objc(FileSharePlugin)
public class FileSharePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FileSharePlugin"
    public let jsName = "FileShare"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise)
    ]

    @objc func share(_ call: CAPPluginCall) {
        guard let fileName = call.getString("fileName"), !fileName.isEmpty,
              !fileName.contains("/") else { return call.reject("Must provide a plain file name") }
        guard let text = call.getString("text") else { return call.reject("Must provide text") }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = folder.appendingPathComponent(fileName)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try Data(text.utf8).write(to: file, options: [.atomic, .completeFileProtection])
        } catch {
            return call.reject("Could not write the file: \(error.localizedDescription)")
        }
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController else {
                try? FileManager.default.removeItem(at: folder)
                return call.reject("No screen to show the share sheet on")
            }
            let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            sheet.completionWithItemsHandler = { _, completed, _, _ in
                try? FileManager.default.removeItem(at: folder)
                call.resolve(["completed": completed])
            }
            // An iPad shows the sheet as a popover, which needs an anchor.
            if let popover = sheet.popoverPresentationController {
                popover.sourceView = presenter.view
                popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.maxY - 80, width: 0, height: 0)
                popover.permittedArrowDirections = []
            }
            presenter.present(sheet, animated: true)
        }
    }
}
