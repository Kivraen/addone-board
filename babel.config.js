module.exports = function (api) {
  api.cache(true);

  return {
    presets: [
      [
        "babel-preset-expo",
        {
          // Web only: zustand's browser build reads `import.meta.env`, which a classic
          // (non-module) web bundle cannot parse. Native builds are unchanged.
          web: { unstable_transformImportMeta: true },
        },
      ],
    ],
  };
};
