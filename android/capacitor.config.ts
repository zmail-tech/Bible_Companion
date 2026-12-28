import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'org.zmailapp.biblecompanion',
  appName: 'Bible Companion',
  webDir: 'www',
  server: {
    androidScheme: 'https',
  },
};

export default config;
