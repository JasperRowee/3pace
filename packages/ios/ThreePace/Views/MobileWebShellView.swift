import SwiftUI
import UIKit
import WebKit

/// Full-bleed WKWebView subclass that synchronizes true UIWindow hardware safe-area insets
/// (Dynamic Island + Home Indicator) directly into `@3pace/mobile` CSS variables (`--tp-safe-top` / `--tp-safe-bottom`).
final class SafeAreaWebView: WKWebView {
    override func didMoveToWindow() {
        super.didMoveToWindow()
        syncSafeAreaVariables()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        syncSafeAreaVariables()
    }

    func syncSafeAreaVariables() {
        let insets = window?.safeAreaInsets ?? safeAreaInsets
        let top = Int(ceil(insets.top))
        let bottom = Int(ceil(insets.bottom))
        let js = """
        (function(){
          var root = document.documentElement;
          if (root) {
            root.style.setProperty('--tp-safe-top', '\(top)px');
            root.style.setProperty('--tp-safe-bottom', '\(bottom)px');
          }
        })();
        """
        evaluateJavaScript(js, completionHandler: nil)
    }
}

/// Native iOS WebView shell hosting the unified `@3pace/mobile` 4-Tab UI
/// (`消息` · `工作台` · `通讯录` · `我的`) served from `http://<host>:19300/?view=mobile`.
struct MobileWebShellView: UIViewRepresentable {
    let serverURL: String
    var onLoadFailure: ((String) -> Void)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(onLoadFailure: onLoadFailure)
    }

    func makeUIView(context: Context) -> SafeAreaWebView {
        let contentController = WKUserContentController()
        let viewportScript = WKUserScript(
            source: """
            (function(){
              var meta = document.querySelector('meta[name="viewport"]');
              var content = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover';
              if (meta) { meta.setAttribute('content', content); }
              else if (document.head) {
                meta = document.createElement('meta');
                meta.name = 'viewport';
                meta.content = content;
                document.head.appendChild(meta);
              }
            })();
            """,
            injectionTime: .atDocumentEnd,
            forMainFrameOnly: true
        )
        contentController.addUserScript(viewportScript)

        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        config.allowsInlineMediaPlayback = true
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let webView = SafeAreaWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = true
        webView.backgroundColor = Theme.uiCanvas
        webView.scrollView.backgroundColor = Theme.uiCanvas
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.allowsBackForwardNavigationGestures = false

        context.coordinator.lastLoadedURL = targetURLString
        loadTarget(webView)
        return webView
    }

    func updateUIView(_ webView: SafeAreaWebView, context: Context) {
        context.coordinator.onLoadFailure = onLoadFailure
        let desired = targetURLString
        if context.coordinator.lastLoadedURL != desired {
            context.coordinator.lastLoadedURL = desired
            loadTarget(webView)
        }
        webView.syncSafeAreaVariables()
    }

    private var targetURLString: String {
        let cleaned = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let base = (cleaned.hasPrefix("http://") || cleaned.hasPrefix("https://")) ? cleaned : "http://\(cleaned)"
        return "\(base)/?view=mobile"
    }

    private func loadTarget(_ webView: SafeAreaWebView) {
        guard let url = URL(string: targetURLString) else {
            onLoadFailure?("无效的服务地址：\(serverURL)")
            return
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 10
        webView.load(request)
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var lastLoadedURL: String?
        var onLoadFailure: ((String) -> Void)?

        init(onLoadFailure: ((String) -> Void)?) {
            self.onLoadFailure = onLoadFailure
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            (webView as? SafeAreaWebView)?.syncSafeAreaVariables()
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationResponse: WKNavigationResponse,
            decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
        ) {
            if navigationResponse.isForMainFrame,
               let http = navigationResponse.response as? HTTPURLResponse,
               http.statusCode >= 400 {
                decisionHandler(.cancel)
                onLoadFailure?("移动界面暂未就绪 (HTTP \(http.statusCode))，请确认电脑端 3pace 正在运行")
                return
            }
            decisionHandler(.allow)
        }

        func webView(
            _ webView: WKWebView,
            didFailProvisionalNavigation navigation: WKNavigation!,
            withError error: Error
        ) {
            let nsErr = error as NSError
            if nsErr.code == NSURLErrorCancelled { return }
            onLoadFailure?("无法加载移动界面：\(error.localizedDescription)")
        }
    }
}
