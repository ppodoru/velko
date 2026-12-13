import type { VelkoApi } from '../electron/preload';

declare global {
  interface Window {
    velko: VelkoApi;
  }
}

export {};
