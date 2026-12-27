import 'dotenv/config';
import { buildApp } from './app';
import { parseEnv } from './config/env';

async function main(): Promise<void> {
  const config = parseEnv(process.env);
  const app = await buildApp({ config });
  await app.listen({ port: config.PORT, host: config.HOST });
  app.log.info(
    { app: config.APP_NAME, version: config.APP_VERSION, port: config.PORT },
    '服务已启动',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, '正在关闭服务');
    try {
      await app.close();
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, '关闭服务失败');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : '未知错误';
  console.error(`服务启动失败: ${message}`);
  process.exit(1);
});
