// Expo SDK 55 creates the main window in didFinishLaunching. UIKit now
// requires the window to belong to the scene supplied at connection time.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

function configureScenes(plist) {
  plist.UIApplicationSceneManifest = {
    UIApplicationSupportsMultipleScenes: false,
    UISceneConfigurations: {
      UIWindowSceneSessionRoleApplication: [
        { UISceneConfigurationName: "AddOne", UISceneDelegateClassName: "AddOneSceneDelegate" },
      ],
    },
  };
  return plist;
}

function useSceneWindow(source) {
  if (source.includes("@objc(AddOneSceneDelegate)")) return source;
  const startup = /window = UIWindow\(frame: UIScreen\.main\.bounds\)\s+factory\.startReactNative\(\s*withModuleName: "main",\s*in: window,\s*launchOptions: launchOptions\)/;
  if (!startup.test(source) || !source.includes("var window: UIWindow?")) {
    throw new Error("Expo AppDelegate startup changed. Check the AddOne scene integration.");
  }
  const app = source
    .replace("var window: UIWindow?", "var window: UIWindow?\n  var pendingLaunchOptions: [UIApplication.LaunchOptionsKey: Any]?")
    .replace(startup, "pendingLaunchOptions = launchOptions");
  return app + "\n" + readFileSync(join(__dirname, "AddOneSceneDelegate.swift"), "utf8");
}

module.exports = function withIosScenes(config) {
  const { withAppDelegate, withInfoPlist } = require("expo/config-plugins");
  config = withInfoPlist(config, (mod) => {
    mod.modResults = configureScenes(mod.modResults);
    return mod;
  });
  return withAppDelegate(config, (mod) => {
    mod.modResults.contents = useSceneWindow(mod.modResults.contents);
    return mod;
  });
};
module.exports.configureScenes = configureScenes;
module.exports.useSceneWindow = useSceneWindow;
