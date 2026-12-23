// Xcode 27 rejects legacy pod deployment targets. Keep the app's 15.1 minimum.
// Expo Router 55 also needs to guard UIAction.subtitle on iOS 15.
const { withPodfile } = require("expo/config-plugins");

module.exports = function withIosBuild(config) {
  return withPodfile(config, (mod) => {
    const hook = "post_install do |installer|";
    const marker = "# AddOne iOS compatibility";
    const patch = `
    ${marker}
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |configuration|
        settings = configuration.build_settings
        current = settings['IPHONEOS_DEPLOYMENT_TARGET']
        settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.1' if current && current.to_f < 15.1
      end
    end
    preview = File.join(__dir__, '../node_modules/expo-router/ios/LinkPreview/LinkPreviewNativeActionView.swift')
    if File.exist?(preview)
      source = File.read(preview)
      fixed = source.gsub("if let subtitle = subtitle {", "if #available(iOS 16.0, *), let subtitle = subtitle {")
      File.write(preview, fixed) if fixed != source
    end`;
    if (!mod.modResults.contents.includes(marker)) {
      if (!mod.modResults.contents.includes(hook)) throw Error("Missing iOS post_install hook");
      mod.modResults.contents = mod.modResults.contents.replace(hook, hook + patch);
    }
    return mod;
  });
};
