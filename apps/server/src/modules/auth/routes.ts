import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Env } from '../../config/env';
import { requireAuthUser } from '../../plugins/auth';
import { parseInput } from '../../validation';
import type { AuthService } from './auth-service';

const loginSchema = z.object({
  code: z.string().min(1).max(256),
});

const devLoginSchema = z.object({
  devUserKey: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, '测试账号仅支持字母、数字、下划线和短横线'),
});

export function registerAuthRoutes(
  app: FastifyInstance,
  authService: AuthService,
  config: Env,
): void {
  app.post('/api/v1/auth/login', async (request) => {
    const body = parseInput(loginSchema, request.body);
    return authService.loginWithCode(body.code);
  });

  if (config.AUTH_DEV_LOGIN && config.NODE_ENV !== 'production') {
    app.post('/api/v1/auth/dev-login', async (request) => {
      const body = parseInput(devLoginSchema, request.body);
      return authService.devLogin(body.devUserKey);
    });
  }

  app.get('/api/v1/me', { preHandler: app.authenticate }, async (request) => {
    const user = requireAuthUser(request);
    return { user: await authService.me(user.id) };
  });
}
