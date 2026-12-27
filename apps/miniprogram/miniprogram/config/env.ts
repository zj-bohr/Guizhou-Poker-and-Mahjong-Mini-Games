export type RuntimeEnv = 'develop' | 'trial' | 'release';

export interface EnvConfig {
  runtime: RuntimeEnv;
  apiBaseUrl: string;
  wsBaseUrl: string;
  devLogin: boolean;
  /** 体验版/正式版走微信云托管私有协议（callContainer / connectContainer），无需配置服务器域名 */
  useCloudContainer: boolean;
  cloudEnvId: string;
  cloudServiceName: string;
}

// 当前微信云托管环境与服务；使用私有协议时不需要在小程序后台配置服务器域名。
export const CLOUD_ENV_ID = 'prod-d7gm6t0mx89e9edf4';
export const CLOUD_SERVICE_NAME = 'express-0yfe';

// 公网访问域名，仅作为未启用云托管私有协议时的回退地址。
const CLOUD_RUN_ORIGIN = 'https://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com';

const CONFIGS: Record<RuntimeEnv, EnvConfig> = {
  develop: {
    runtime: 'develop',
    apiBaseUrl: 'http://127.0.0.1:3000',
    wsBaseUrl: 'ws://127.0.0.1:3000/ws',
    devLogin: true,
    useCloudContainer: false,
    cloudEnvId: CLOUD_ENV_ID,
    cloudServiceName: CLOUD_SERVICE_NAME,
  },
  trial: {
    runtime: 'trial',
    apiBaseUrl: CLOUD_RUN_ORIGIN,
    wsBaseUrl: `${CLOUD_RUN_ORIGIN.replace(/^https:/, 'wss:')}/ws`,
    devLogin: false,
    useCloudContainer: true,
    cloudEnvId: CLOUD_ENV_ID,
    cloudServiceName: CLOUD_SERVICE_NAME,
  },
  release: {
    runtime: 'release',
    apiBaseUrl: CLOUD_RUN_ORIGIN,
    wsBaseUrl: `${CLOUD_RUN_ORIGIN.replace(/^https:/, 'wss:')}/ws`,
    devLogin: false,
    useCloudContainer: true,
    cloudEnvId: CLOUD_ENV_ID,
    cloudServiceName: CLOUD_SERVICE_NAME,
  },
};

export function detectRuntimeEnv(): RuntimeEnv {
  try {
    const info = wx.getAccountInfoSync();
    const version = info.miniProgram.envVersion;
    if (version === 'develop' || version === 'trial' || version === 'release') {
      return version;
    }
  } catch {
    // 某些基础库或测试环境拿不到环境信息，按开发环境处理。
  }
  return 'develop';
}

export function getEnvConfig(runtime: RuntimeEnv = detectRuntimeEnv()): EnvConfig {
  return CONFIGS[runtime] ?? CONFIGS.develop;
}

export function isPlaceholderApiUrl(apiBaseUrl: string): boolean {
  return apiBaseUrl.includes('REPLACE_WITH_CLOUD_RUN_HOST');
}
