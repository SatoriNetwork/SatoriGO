import SwiftUI
import Capacitor

/// The wallet's web view. A subclass of Capacitor's controller so the app's
/// own native code (plugins that live in this target instead of in an npm
/// package) can be registered with the bridge before the page loads.
class WalletViewController: CAPBridgeViewController {
    /// Covers the wallet while the app is not active, so the app switcher's
    /// snapshot (and anyone glancing at it) shows no balance, address or phrase.
    private let privacyCover: UIView = {
        let cover = UIView()
        cover.backgroundColor = UIColor(red: 13 / 255, green: 13 / 255, blue: 13 / 255, alpha: 1)
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        return cover
    }()

    override func capacitorDidLoad() {
        // The launch animation, over the web view from the first frame.
        let launch = LaunchView(frame: view.bounds)
        view.addSubview(launch)
        let launchPlugin = LaunchPlugin()
        launchPlugin.launchView = launch
        bridge?.registerPluginInstance(launchPlugin)
        bridge?.registerPluginInstance(SecureVaultPlugin())
        bridge?.registerPluginInstance(FileSharePlugin())
        bridge?.registerPluginInstance(ClipboardPlugin())
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(coverWallet), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(uncoverWallet), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(keyboardWillChange(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        center.addObserver(self, selector: #selector(keyboardDidShow), name: UIResponder.keyboardDidShowNotification, object: nil)
    }

    /// The keyboard: the web view keeps its size (Keyboard `resize: none` in
    /// capacitor.config.ts) and the page makes room itself, in step with the
    /// keys. This tells it how much of the screen the keyboard will cover and
    /// how long it takes to get there (`--keyboard`, `--keyboard-time` and
    /// `data-keyboard` on <html>, see global.css). Resizing the web view
    /// instead made the page jump after the keys, and sometimes jump back.
    @objc private func keyboardWillChange(_ note: Notification) {
        guard let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue,
              let webView = webView else { return }
        let keys = view.convert(end, from: nil)
        let cover = max(0, Int(view.bounds.maxY - keys.minY))
        let time = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
        let js = "(function(r){r.style.setProperty('--keyboard-time','\(time)s');"
            + "r.style.setProperty('--keyboard','\(cover)px');"
            + "r.toggleAttribute('data-keyboard',\(cover > 0));})(document.documentElement)"
        webView.evaluateJavaScript(js)
        // The page never scrolls as a whole (scrollEnabled: false).
        webView.scrollView.contentOffset = .zero
    }

    /// Once the keys are up, the field being typed in is in sight: its own
    /// list scrolls to it if the room the page made has hidden it.
    @objc private func keyboardDidShow() {
        webView?.scrollView.contentOffset = .zero
        webView?.evaluateJavaScript("(function(e){if(e&&e!==document.body)e.scrollIntoView({block:'nearest',behavior:'smooth'})})(document.activeElement)")
    }

    @objc private func coverWallet() {
        // Our own Face ID prompt makes the app inactive too; the wallet stays
        // visible behind it (the prompt is the system's, over our lock screen).
        if SecureVaultPlugin.promptShowing { return }
        privacyCover.frame = view.bounds
        view.addSubview(privacyCover)
    }

    @objc private func uncoverWallet() {
        privacyCover.removeFromSuperview()
        // Tell the page the app is active again. A web view's own visibility
        // state can stay "hidden" after the phone sleeps, so the page does not
        // rely on it: on this it locks if the idle time passed, drops stale
        // connections and refreshes (LiveApp.tsx).
        webView?.evaluateJavaScript("window.dispatchEvent(new Event('satori-resume'))")
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        WalletViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
