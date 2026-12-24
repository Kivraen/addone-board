const { getSentryExpoConfig } = require("@sentry/react-native/metro");

// The browser version sends error reports only: no screen recordings and no feedback form.
const config = getSentryExpoConfig(__dirname, { includeWebFeedback: false, includeWebReplay: false });

// Keep Metro out of large backup/experiment folders that are not part of the app bundle.
config.resolver.blockList = [
  config.resolver.blockList ?? [],
  /[/\\]AddOne-Experiments[/\\].*/,
  /[/\\]node_modules_sdk54_backup[/\\].*/,
].flat();

module.exports = config;
