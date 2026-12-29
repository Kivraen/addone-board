const rawVariant = process.env.APP_VARIANT?.trim() || "development";

if (rawVariant !== "development" && rawVariant !== "beta" && rawVariant !== "production") {
  throw new Error(`Unsupported APP_VARIANT: ${rawVariant}`);
}

const variant = rawVariant;
const isBeta = variant === "beta";
const isProduction = variant === "production";
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim() || "";
const sentryOrganization = process.env.SENTRY_ORG?.trim() || "";
const sentryProject = process.env.SENTRY_PROJECT?.trim() || "";
const sentryUrl = process.env.SENTRY_URL?.trim() || "https://sentry.io/";

const sentryPlugin =
  sentryAuthToken && sentryOrganization && sentryProject
    ? [
        "@sentry/react-native/expo",
        {
          organization: sentryOrganization,
          project: sentryProject,
          url: sentryUrl,
        },
      ]
    : null;

// The Home Screen widgets, one for each style (widgets/addone-widgets.tsx). Each can be set to one of
// the person's boards; the app fills in the names, and "Automatic" is the first board.
const widget = (name, displayName, description, supportedFamilies) => ({
  name,
  displayName,
  description,
  ios: {
    supportedFamilies,
    contentMarginsDisabled: true,
    // What the widget shows until the app has run once.
    initialLayout: "./widgets/addone-widgets.tsx",
    configuration: {
      title: displayName,
      parameters: {
        habit: {
          title: "Habit",
          type: "enum",
          dynamic: true,
          values: [{ name: "Automatic", value: "Automatic" }],
          default: "Automatic",
        },
      },
    },
  },
});
const homeSizes = ["systemSmall", "systemMedium"];

// Path the web app is served under, empty for the root. Set by web/app/build.mjs only.
const webBasePath = process.env.ADDONE_WEB_BASE_PATH?.trim() || "";

const variantConfig = {
  development: {
    name: "AddOne",
    scheme: "addone",
    bundleIdentifier: "studio.addone.dev",
    packageName: "studio.addone.dev",
  },
  beta: {
    name: "AddOne Beta",
    scheme: "addone-beta",
    bundleIdentifier: "studio.addone.beta",
    packageName: "studio.addone.beta",
  },
  production: {
    name: "AddOne",
    scheme: "addone",
    bundleIdentifier: "studio.addone",
    packageName: "studio.addone",
  },
}[variant];

module.exports = {
  expo: {
    name: variantConfig.name,
    slug: "addone-app",
    scheme: variantConfig.scheme,
    version: "2.9.0",
    orientation: "default",
    userInterfaceStyle: "dark",
    icon: "./assets/branding/app-icon-rounded.png",
    assetBundlePatterns: ["**/*"],
    experiments: {
      typedRoutes: true,
      ...(webBasePath ? { baseUrl: webBasePath } : {}),
    },
    web: {
      bundler: "metro",
      favicon: "./assets/branding/app-icon-rounded.png",
      output: "single",
    },
    plugins: [
      // One file per version: a tab that was open during an update would ask for parts that are gone.
      ["expo-router", { asyncRoutes: { web: false } }],
      "expo-sharing",
      "@react-native-community/datetimepicker",
      "expo-image",
      "expo-updates",
      // The words and the moment come from the server (send-notifications); nothing wakes the app.
      ["expo-notifications", { mode: variant === "development" ? "development" : "production" }],
      [
        // expo-widgets, and what lets the widgets update while the app is closed.
        "./plugins/with-widget-updates",
        {
          apsEnvironment: variant === "development" ? "development" : "production",
          bundleIdentifier: `${variantConfig.bundleIdentifier}.widgets`,
          groupIdentifier: `group.${variantConfig.bundleIdentifier}`,
          widgets: [
            widget("AddOneBoard", "Board", "Your board, in its own case.", homeSizes),
            widget("AddOneNumber", "Number", "This week, with your latest weeks beside it.", homeSizes),
            widget("AddOneWeek", "Week", "The days of this week as large lights.", homeSizes),
            widget("AddOneLock", "Lock Screen", "Your board or this week, above your notifications.", [
              "accessoryRectangular",
              "accessoryCircular",
            ]),
          ],
        },
      ],
      [
        "expo-splash-screen",
        {
          image: "./assets/branding/logos/ao_white_chmrk.png",
          imageWidth: 120,
          resizeMode: "contain",
          backgroundColor: "#000000",
        },
      ],
      ...(sentryPlugin ? [sentryPlugin] : []),
      [
        "expo-image-picker",
        {
          cameraPermission: "AddOne uses the camera so you can take a profile photo.",
          microphonePermission: false,
          photosPermission: "AddOne uses your photo library so you can choose a profile photo.",
        },
      ],
      [
        "expo-secure-store",
        {
          faceIDPermission: false,
        },
      ],
    ],
    // expo-updates runtime: kept to defaults for v1 launch. `eas update:configure
    // --channel production` (owner step, run once when first prod TestFlight
    // build is queued) creates the EAS channel binding + injects the updates.url
    // + runtimeVersion policy. Without that step expo-updates is a no-op shim in
    // the build, not a regression.
    runtimeVersion: {
      policy: "appVersion",
    },
    ios: {
      bundleIdentifier: variantConfig.bundleIdentifier,
      supportsTablet: false,
      infoPlist: {
        ITSAppUsesNonExemptEncryption: false,
        NSMotionUsageDescription: "Tilt your iPhone to change the viewing angle of your AddOne board.",
        NSLocalNetworkUsageDescription:
          "AddOne uses your local network during first-boot and recovery to send Wi-Fi credentials to your device.",
      },
    },
    android: {
      adaptiveIcon: {
        backgroundColor: "#000000",
        foregroundImage: "./assets/branding/android-adaptive-foreground-rounded.png",
      },
      package: variantConfig.packageName,
    },
    extra: {
      appVariant: variant,
      isProduction,
      eas: {
        projectId: "fe435038-1f31-49e0-9317-9a9a48b1fa04",
      },
    },
  },
};
