import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuthUser } from '../../plugins/auth';
import { parseInput } from '../../validation';
import type { MessageService } from './message-service';

const roomParamsSchema = z.object({
  roomId: z.string().min(1).max(64),
});

const listQuerySchema = z.object({
  beforeSeq: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const sendTextSchema = z.object({
  content: z.string().min(1).max(4000),
  clientMsgId: z.string().min(1).max(64),
});

export function registerMessageRoutes(app: FastifyInstance, messageService: MessageService): void {
  app.get(
    '/api/v1/rooms/:roomId/messages',
    { preHandler: app.authenticate },
    async (request) => {
      const user = requireAuthUser(request);
      const params = parseInput(roomParamsSchema, request.params);
      const query = parseInput(listQuerySchema, request.query ?? {});
      return messageService.listMessages(params.roomId, user.id, query);
    },
  );

  app.post(
    '/api/v1/rooms/:roomId/messages/text',
    { preHandler: app.authenticate },
    async (request, reply) => {
      const user = requireAuthUser(request);
      const params = parseInput(roomParamsSchema, request.params);
      const body = parseInput(sendTextSchema, request.body);
      const message = await messageService.sendText(params.roomId, user.id, body);
      return reply.code(201).send({ message });
    },
  );
}
