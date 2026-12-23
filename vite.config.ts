import type { Plugin } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

function captureCorsPlugin(): Plugin {
  const applyCors = (
    req: { url?: string },
    res: { setHeader: (name: string, value: string) => void },
    next: () => void,
  ) => {
    const pathOnly = (req.url ?? "").split("?", 1)[0] ?? "";
    if (pathOnly.startsWith("/vendor/") || pathOnly.startsWith("/capture/")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }
    next();
  };
  return {
    name: "app-builder:capture-cors",
    configureServer(server) {
      server.middlewares.use(applyCors);
    },
    configurePreviewServer(server) {
      server.middlewares.use(applyCors);
    },
  };
}

export default defineConfig(({ command, isPreview }) => ({
  base: "/htmltomp4/",
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    captureCorsPlugin(),
    tailwindcss(),
    tanstackStart(),
    ...(command === "build" || isPreview
      ? [
          nitro({
            preset: "vercel",
          }),
        ]
      : []),
    viteReact(),
  ],
}));
