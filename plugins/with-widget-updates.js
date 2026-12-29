// expo-widgets, with widgets that also update while the app is closed.
//
// On its own expo-widgets shows only what the app left behind. This adds to the Swift code it writes:
//   - before a widget draws, it asks our server for its boards (edge function widget-content), with the address and
//     the key the app left in its props (`server`, lib/home-widget.ts). Without an answer it shows what it has.
//   - it looks again every 2 hours, as far as iOS allows. From iOS 26 on it does when our server sends a push, and every
//     3 hours besides. When the server refuses the key, it stays quiet until the app writes again.
//   - the widgets' own right to receive pushes.
// It stops the build when expo-widgets writes something else than what it knows: read the new code then.

const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");
const plist = require("@expo/plist").default;
const withWidgets = require("expo-widgets/app.plugin.js").default;

const TARGET = "ExpoWidgetsTarget";

function change(source, file, changes) {
  for (const [from, to] of changes) {
    if (source.split(from).length !== 2) throw new Error(`with-widget-updates: ${file} is not what this knows. Looked for once:\n${from}`);
    source = source.replace(from, () => to);
  }
  return source;
}

const changeWidget = (source, name) =>
  change(source, `${name}.swift`, [
    [
      `    let entries = self.parseTimeline(configuration: configuration)
    let timeline = Timeline<${name}TimelineEntry>(entries: entries, policy: .atEnd)`,
      `    await WidgetServer.shared.refresh("${name}")
    let entries = self.parseTimeline(configuration: configuration)
    let timeline = Timeline<${name}TimelineEntry>(entries: entries, policy: WidgetServer.policy(for: "${name}"))`,
    ],
    [`WidgetsStorage.getArray(forKey: "__expo_widgets_${name}_timeline")`, `WidgetServer.timeline(for: "${name}")`],
    [
      `  var body: some WidgetConfiguration {
    return AppIntentConfiguration(`,
      `  var body: some WidgetConfiguration {
    if #available(iOS 26.0, *) {
      return configuration.pushHandler(WidgetPushes.self)
    }
    return configuration
  }

  private var configuration: some WidgetConfiguration {
    return AppIntentConfiguration(`,
    ],
  ]);

function withWidgetUpdates(config, { apsEnvironment, ...props }) {
  const names = props.widgets.map((widget) => widget.name);

  // Mods run in reverse: this one, added first, runs once expo-widgets has written its files.
  config = withDangerousMod(config, [
    "ios",
    (modConfig) => {
      const folder = path.join(modConfig.modRequest.platformProjectRoot, TARGET);
      const edit = (file, make) => fs.writeFileSync(path.join(folder, file), make(fs.readFileSync(path.join(folder, file), "utf8")));
      for (const name of names) edit(`${name}.swift`, (source) => changeWidget(source, name));
      // In a file the Xcode project has already.
      edit("index.swift", (source) => `${source}\n\n${fs.readFileSync(path.join(__dirname, "widget-server.swift"), "utf8")}`);
      edit(`${TARGET}.entitlements`, (source) => plist.build({ ...plist.parse(source), "aps-environment": apsEnvironment }));
      return modConfig;
    },
  ]);

  config = withWidgets(config, props);

  // EAS takes the signing rights from here.
  const extension = config.extra?.eas?.build?.experimental?.ios?.appExtensions?.find(({ targetName }) => targetName === TARGET);
  if (!extension) throw new Error("with-widget-updates: expo-widgets no longer tells EAS about the widgets.");
  extension.entitlements = { ...extension.entitlements, "aps-environment": apsEnvironment };
  return config;
}

module.exports = withWidgetUpdates;
