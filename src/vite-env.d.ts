/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare module 'audiox-neural-runtime-base' {
  export * from '@audio/neural-runtime'
}

declare const __APP_VERSION__: string
declare const __APP_BUILD__: string
