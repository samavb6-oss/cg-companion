import { defineConfig } from "wxt";

export default defineConfig({
  manifest: ({ browser }) => ({
    name: "CG Companion",
    description:
      "A free browser companion with webpage understanding, visual capture and permission-controlled assistance.",
    version: "0.1.0",
    permissions: ["activeTab", "scripting", "clipboardWrite"],
    action: {
      default_title: "Open CG Companion",
    },
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              id: "cg-companion@samsdigits.local",
              data_collection_permissions: {
                required: ["none"],
              },
              strict_min_version: "140.0",
            },
          },
        }
      : {}),
  }),
});
