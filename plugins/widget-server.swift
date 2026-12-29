/// Asks our server for what the widgets show, so that they can change while the app is closed.
/// The app leaves the address and the key in the props of its timeline. What the server answers is
/// kept apart and only counts for that timeline: as soon as the app writes a new one, or empties
/// the widgets at a sign-out, the answer is no longer used.
actor WidgetServer {
  static let shared = WidgetServer()

  private static let answerKey = "addone_widget_answer"
  private static let tokenKey = "addone_widget_push_token"
  /// Four widgets that are drawn at once ask once.
  private static let sameMoment = 8_000

  private var asking: Task<Void, Never>?

  private struct Source {
    let url: URL
    let key: String
    /// When the app wrote the timeline.
    let written: Int
    let props: [String: Any]
  }

  private static var defaults: UserDefaults? {
    UserDefaults(suiteName: Bundle.main.object(forInfoDictionaryKey: "ExpoWidgetsAppGroupIdentifier") as? String)
  }

  private static var now: Int { Int(Date().timeIntervalSince1970 * 1000) }

  private static func stored(_ name: String) -> [Any]? {
    defaults?.array(forKey: "__expo_widgets_\(name)_timeline")
  }

  private static func source(_ name: String) -> Source? {
    guard let first = stored(name)?.first as? [String: Any],
          let props = first["props"] as? [String: Any],
          let server = props["server"] as? [String: Any],
          let address = server["url"] as? String, let url = URL(string: address), url.scheme == "https",
          let key = server["key"] as? String,
          let written = (server["at"] as? NSNumber)?.intValue else {
      return nil
    }
    return Source(url: url, key: key, written: written, props: props)
  }

  /// The last answer, if it is for this timeline.
  private static func answer(for source: Source) -> [String: Any]? {
    guard let data = defaults?.data(forKey: answerKey),
          let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          answer["key"] as? String == source.key,
          (answer["written"] as? NSNumber)?.intValue == source.written else {
      return nil
    }
    return answer
  }

  /// What a widget shows from now on: the server's boards in the app's props, or what the app left.
  static func timeline(for name: String) -> [Any]? {
    guard let source = source(name) else { return stored(name) }
    if answer(for: source)?["ended"] as? Bool == true {
      // The sign-in ended without this phone's app: empty, as after a sign-out.
      var props = source.props
      props["boards"] = [Any]()
      return [["timestamp": now, "props": props] as [String: Any]]
    }
    guard let moments = answer(for: source)?["moments"] as? [[String: Any]], !moments.isEmpty else {
      return stored(name)
    }
    return moments.map { moment -> [String: Any] in
      var props = source.props
      props["boards"] = moment["boards"]
      return ["timestamp": moment["timestamp"] ?? 0, "props": props]
    }
  }

  /// Not often. With pushes even less.
  static func policy(for name: String) -> TimelineReloadPolicy {
    guard let source = source(name) else { return .atEnd }
    let last = answer(for: source)
    if last?["ended"] != nil { return .never }
    guard last?["refused"] == nil else { return .atEnd }
    let hours: Double = defaults?.string(forKey: tokenKey) == nil ? 2 : 3
    return .after(Date().addingTimeInterval(hours * 3600))
  }

  func refresh(_ name: String) async {
    if let asking {
      await asking.value
      return
    }
    let task = Task { await Self.ask(name) }
    asking = task
    await task.value
    asking = nil
  }

  private static func ask(_ name: String) async {
    guard let source = source(name) else {
      // Signed out: nothing of the last person stays on the phone.
      defaults?.removeObject(forKey: answerKey)
      return
    }
    let boards = (source.props["boards"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
    guard !boards.isEmpty else { return }

    let token = defaults?.string(forKey: tokenKey)
    let last = answer(for: source)
    if last?["refused"] != nil { return }
    let asked = (last?["asked"] as? NSNumber)?.intValue ?? 0
    let knowsToken = token == nil || token == last?["token"] as? String
    if knowsToken && now - max(source.written, asked) < sameMoment { return }

    var body: [String: Any] = ["key": source.key, "boards": boards]
    if let token { body["token"] = token }
    var request = URLRequest(url: source.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONSerialization.data(withJSONObject: body)

    guard let (data, response) = try? await URLSession.shared.data(for: request) else { return }
    // The app wrote meanwhile, or the person signed out: this answer is for what was there before.
    guard let present = Self.source(name), present.key == source.key, present.written == source.written else { return }
    let status = (response as? HTTPURLResponse)?.statusCode
    if status == 401 {
      // Signed out, or switched off on the server: quiet until the app writes again.
      let reply = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      let ended = reply?["ended"] as? Bool == true
      var kept: [String: Any] = ended ? ["ended": true] : last ?? [:]
      kept["key"] = source.key
      kept["written"] = source.written
      kept["refused"] = true
      keep(answer: kept)
      return
    }
    guard status == 200,
          let received = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let moments = received["moments"] as? [[String: Any]] else {
      return
    }
    var kept: [String: Any] = ["key": source.key, "written": source.written, "asked": now, "moments": moments]
    if let token { kept["token"] = token }
    keep(answer: kept)
  }

  private static func keep(answer: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: answer) {
      defaults?.set(data, forKey: answerKey)
    }
  }

  /// Apple's address for the widgets of this phone. The next question takes it along.
  static func keep(token: Data) {
    let text = token.map { String(format: "%02x", $0) }.joined()
    guard text != defaults?.string(forKey: tokenKey) else { return }
    defaults?.set(text, forKey: tokenKey)
    WidgetCenter.shared.reloadAllTimelines()
  }
}

@available(iOS 26.0, *)
struct WidgetPushes: WidgetPushHandler {
  func pushTokenDidChange(_ pushInfo: WidgetPushInfo, widgets: [WidgetInfo]) {
    WidgetServer.keep(token: pushInfo.token)
  }
}
