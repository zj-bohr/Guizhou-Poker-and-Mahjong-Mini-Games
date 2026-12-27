import type { Env } from './config/env';
import type { AppContainer } from './app';

declare module 'fastify' {
  interface FastifyInstance {
    config: Env;
    authenticate: (
      request: import('fastify').FastifyRequest,
      reply: import('fastify').FastifyReply,
    ) => Promise<void>;
    container: AppContainer;
  }

  interface FastifyRequest {
    authUser?: { id: string };
  }
}
