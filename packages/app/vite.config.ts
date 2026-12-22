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
 * An inlined Worker runs from a `blob:` URL, where Bun cannot look a package up by name.
 * Gives Zova's native addon its full path instead, so the build runs only from this checkout.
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
  plugins: [solidUniversal()],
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
