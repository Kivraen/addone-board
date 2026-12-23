import assert from "node:assert/strict";
import test from "node:test";
import scenes from "../plugins/with-ios-scenes.js";
import config from "../app.config.js";

const expoDelegate = `class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?
  func start() {
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
  }
}`;

test("iOS registers the same scene delegate that creates the single React Native window", () => {
  assert.ok(config.expo.plugins.includes("./plugins/with-ios-scenes"));
  const manifest = scenes.configureScenes({}).UIApplicationSceneManifest;
  assert.equal(manifest.UIApplicationSupportsMultipleScenes, false);
  const [scene] = manifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication;
  const source = scenes.useSceneWindow(expoDelegate);
  assert.ok(source.includes("@objc(" + scene.UISceneDelegateClassName + ")"));
  assert.doesNotMatch(source, /UIWindow\(frame:/);
  assert.match(source, /UIWindow\(windowScene: scene\)[\s\S]*factory\.startReactNative/);
  assert.equal(source.match(/factory\.startReactNative/g).length, 1);
  assert.equal(scenes.useSceneWindow(source), source);
});

test("an incompatible Expo startup template fails during prebuild", () => {
  assert.throws(() => scenes.useSceneWindow("class AppDelegate {}"), /startup changed/);
});
