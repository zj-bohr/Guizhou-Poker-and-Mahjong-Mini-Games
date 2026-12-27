import { BRAND } from './config/brand';
import { getEnvConfig } from './config/env';

App({
  globalData: {
    appName: BRAND.appName,
    edition: BRAND.edition,
  },
  onLaunch() {
    const env = getEnvConfig();
    if (env.useCloudContainer) {
      try {
        wx.cloud.init({ env: env.cloudEnvId, traceUser: false });
      } catch (error) {
        console.warn('wx.cloud.init 失败', error);
      }
    }
  },
});
