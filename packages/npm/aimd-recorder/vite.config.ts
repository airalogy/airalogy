import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue()],
  build: {
    lib: {
      cssFileName: 'aimd-recorder',
      entry: {
        index: resolve(__dirname, 'src/index.ts'),
        components: resolve(__dirname, 'src/components/index.ts'),
        composables: resolve(__dirname, 'src/composables/index.ts'),
        record: resolve(__dirname, 'src/record/index.ts'),
      },
      formats: ['es'],
    },
    rollupOptions: {
      external: [
        'vue',
        '@vueuse/core',
        'naive-ui',
        // Recorder's widgets and the host editor must share the same editor
        // plugins and Milkdown context, including imports through subpaths.
        /^@airalogy\/aimd-editor(?:\/|$)/,
        /^@milkdown\/kit(?:\/|$)/,
        '@airalogy/aimd-core',
        '@airalogy/aimd-renderer',
      ],
      output: {
        globals: {
          vue: 'Vue',
        },
      },
    },
  },
})
