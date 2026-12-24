// rules/ を実際の WebKit でコンパイルし、セレクタも1つずつ確かめる。macOS で `swift validate.swift <rules のパス>`。
// ルールが1つでも不正だと Safari はリスト全体を捨てるため、配る前に必ず通す。
import Foundation
import WebKit

@MainActor
func run() async throws {
    let directory = URL(fileURLWithPath: CommandLine.arguments[1])
    let store = WKContentRuleListStore(url: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))!
    let webView = WKWebView()
    var failed = false

    for name in ["ads", "trackers"] {
        let json = try String(contentsOf: directory.appending(path: "\(name).json"), encoding: .utf8)
        let started = Date()
        do {
            _ = try await store.compileContentRuleList(forIdentifier: name, encodedContentRuleList: json)
            print("\(name): コンパイル成功 (\(String(format: "%.1f", Date().timeIntervalSince(started))) 秒)")
        } catch {
            print("\(name): コンパイル失敗 \((error as NSError).userInfo)")
            failed = true
        }

        let rules = try JSONSerialization.jsonObject(with: Data(json.utf8)) as! [[String: Any]]
        let selectors = rules.compactMap { ($0["action"] as? [String: Any])?["selector"] as? String }
        let bad = try await webView.callAsyncJavaScript(
            """
            const f = document.createDocumentFragment();
            return selectors.filter((s) => { try { f.querySelector(s); return false } catch { return true } });
            """,
            arguments: ["selectors": selectors], contentWorld: .defaultClient) as! [String]
        print("\(name): セレクタ \(selectors.count) 件、不正 \(bad.count) 件")
        for selector in bad {
            print("  \(selector.prefix(200))")
            failed = true
        }
    }
    exit(failed ? 1 : 0)
}

Task { @MainActor in
    do { try await run() } catch { print(error); exit(1) }
}
RunLoop.main.run()
