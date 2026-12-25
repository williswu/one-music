import type { CapacitorConfig } from "@capacitor/cli";

const appId =
  process.env.CAP_APP_ID ??
  (process.argv.includes("ios")
    ? "com.danchen.onemusic"
    : "com.otterhub.music");

const config: CapacitorConfig = {
  appId,
  appName: "One Music",
  webDir: "dist",
  plugins: {
    SystemBars: {
      insetsHandling: "css",
    },
  },
};

export default config;
