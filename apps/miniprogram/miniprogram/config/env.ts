export type RuntimeEnv = 'develop' | 'trial' | 'release';

export interface EnvConfig {
  runtime: RuntimeEnv;
  apiBaseUrl: string;
  wsBaseUrl: string;
  devLogin: boolean;
}

// 当前微信云托管服务（express-0yfe）的公网访问域名。
// 如果重新创建服务或绑定自定义域名，请同步修改这里。
const CLOUD_RUN_ORIGIN = 'https://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com';

const CONFIGS: Record<RuntimeEnv, EnvConfig> = {
  develop: {
    runtime: 'develop',
    apiBaseUrl: 'http://127.0.0.1:3000',
    wsBaseUrl: 'ws://127.0.0.1:3000/ws',
    devLogin: true,
  },
  trial: {
    runtime: 'trial',
    apiBaseUrl: CLOUD_RUN_ORIGIN,
    wsBaseUrl: `${CLOUD_RUN_ORIGIN.replace(/^https:/, 'wss:')}/ws`,
    devLogin: false,
  },
  release: {
    runtime: 'release',
    apiBaseUrl: CLOUD_RUN_ORIGIN,
    wsBaseUrl: `${CLOUD_RUN_ORIGIN.replace(/^https:/, 'wss:')}/ws`,
    devLogin: false,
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
