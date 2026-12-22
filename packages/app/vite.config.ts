import { builtinModules, createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { defineConfig, type Plugin } from "vite"
import { solidUniversal } from "@solo/solid/vite"

const workerBuiltins = [
  /^node:/,
  /^bun:/,
  ...builtinModules,
]

const driverZovaNative = new URL("../driver-zova/src/native.ts", import.meta.url)

/**
 * Bun cannot look Zova's native addon up by name from an inlined Worker, which runs from a
 * `blob:` URL, or from `dist`, because only driver-zova depends on it. Gives the addon its full
 * path instead, so the build runs only from this checkout.
 */
function zovaNativePath(): Plugin {
  const require = createRequire(driverZovaNative)
  return {
    name: "rowhound:zova-native-path",
    transform(code, id) {
      if (id !== fileURLToPath(driverZovaNative)) return
      return code.replace(/require\("(zova-db-[^"]+)"\)/g, (call, addon: string) => {
        try {
          return `require(${JSON.stringify(require.resolve(addon))})`
        } catch {
          return call // Another platform's addon, which is not installed here.
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [solidUniversal(), zovaNativePath()],
  worker: {
    format: "es",
    plugins: () => [zovaNativePath()],
    rollupOptions: {
      external: workerBuiltins,
    },
  },
  // Solo's plugin only applies to bundled code: left external, Bun would load Solid's
  // server build and Solo would not know the app identifier.
  ssr: {
    noExternal: [/@solo\/solid/, /solid-js/, /@solidjs\//],
  },
  build: {
    ssr: "index.tsx",
    outDir: "dist",
    target: "node20",
  },
})
