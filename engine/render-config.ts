export const viteVersion = "8.4.2";
export const rendererVersion = "chromium-preview-v1";
export const browserEnvironment = {
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light",
  reducedMotion: "reduce",
  deviceScaleFactor: 1,
  serviceWorkers: "block",
} as const;
export const screenIdPattern = /^[a-z][a-z0-9-]{0,63}(?![\s\S])/;
