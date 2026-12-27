import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Env } from '../config/env';
import { Errors } from '../errors';
import { verifyAccessToken } from '../modules/auth/jwt';

export function createAuthenticate(
  config: Env,
): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
  return async (request) => {
    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw Errors.unauthenticated();
    }
    const token = header.slice('Bearer '.length).trim();
    if (!token) throw Errors.unauthenticated();
    const userId = verifyAccessToken(token, config.JWT_SECRET);
    request.authUser = { id: userId };
  };
}

export function requireAuthUser(request: FastifyRequest): { id: string } {
  if (!request.authUser) throw Errors.unauthenticated();
  return request.authUser;
}
