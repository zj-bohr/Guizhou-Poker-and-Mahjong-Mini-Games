import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Env } from '../../config/env';
import { requireAuthUser } from '../../plugins/auth';
import { parseInput } from '../../validation';
import type { JoinMode, RoomService } from './room-service';

const roomParamsSchema = z.object({
  roomId: z.string().min(1).max(64),
});

const joinByCodeSchema = z.object({
  code: z
    .union([z.string(), z.number().int()])
    .transform((value) => String(value))
    .pipe(z.string().min(1).max(12)),
  mode: z.enum(['play', 'spectate']).default('play'),
});

export function registerRoomRoutes(
  app: FastifyInstance,
  roomService: RoomService,
  config: Env,
): void {
  const createRoomSchema = z.object({
    maxPlayers: z.number().int().min(2).max(4).optional(),
    allowSpectators: z.boolean().optional(),
    spectatorLimit: z.number().int().min(1).max(config.SPECTATOR_MAX_LIMIT).optional(),
  });

  const updateSettingsSchema = z
    .object({
      allowSpectators: z.boolean().optional(),
      spectatorLimit: z.number().int().min(1).max(config.SPECTATOR_MAX_LIMIT).optional(),
    })
    .refine((value) => value.allowSpectators !== undefined || value.spectatorLimit !== undefined, {
      message: '至少需要修改一项设置',
    });

  app.post('/api/v1/rooms', { preHandler: app.authenticate }, async (request, reply) => {
    const user = requireAuthUser(request);
    const body = parseInput(createRoomSchema, request.body ?? {});
    const room = await roomService.createRoom(user.id, {
      maxPlayers: body.maxPlayers ?? 4,
      allowSpectators: body.allowSpectators ?? true,
      spectatorLimit: body.spectatorLimit ?? config.SPECTATOR_DEFAULT_LIMIT,
    });
    return reply.code(201).send({ room });
  });

  app.post('/api/v1/rooms/join', { preHandler: app.authenticate }, async (request) => {
    const user = requireAuthUser(request);
    const body = parseInput(joinByCodeSchema, request.body);
    const room = await roomService.joinByCode(user.id, body.code, body.mode as JoinMode);
    return { room };
  });

  app.post('/api/v1/rooms/:roomId/join', { preHandler: app.authenticate }, async (request) => {
    const user = requireAuthUser(request);
    const params = parseInput(roomParamsSchema, request.params);
    const room = await roomService.joinRoom(user.id, params.roomId, 'play');
    return { room };
  });

  app.post('/api/v1/rooms/:roomId/spectate', { preHandler: app.authenticate }, async (request) => {
    const user = requireAuthUser(request);
    const params = parseInput(roomParamsSchema, request.params);
    const room = await roomService.joinRoom(user.id, params.roomId, 'spectate');
    return { room };
  });

  app.get('/api/v1/rooms/:roomId', { preHandler: app.authenticate }, async (request) => {
    const user = requireAuthUser(request);
    const params = parseInput(roomParamsSchema, request.params);
    const room = await roomService.getSnapshot(params.roomId, user.id);
    return { room };
  });

  app.put('/api/v1/rooms/:roomId/settings', { preHandler: app.authenticate }, async (request) => {
    const user = requireAuthUser(request);
    const params = parseInput(roomParamsSchema, request.params);
    const body = parseInput(updateSettingsSchema, request.body);
    const room = await roomService.updateSettings(user.id, params.roomId, body);
    return { room };
  });

  app.post('/api/v1/rooms/:roomId/close', { preHandler: app.authenticate }, async (request) => {
    const user = requireAuthUser(request);
    const params = parseInput(roomParamsSchema, request.params);
    return roomService.closeRoom(user.id, params.roomId);
  });

  app.post('/api/v1/rooms/:roomId/leave', { preHandler: app.authenticate }, async (request, reply) => {
    const user = requireAuthUser(request);
    const params = parseInput(roomParamsSchema, request.params);
    await roomService.leaveRoom(user.id, params.roomId);
    return reply.code(204).send();
  });

  app.get('/api/v1/rooms/:roomId/spectators', { preHandler: app.authenticate }, async (request) => {
    const user = requireAuthUser(request);
    const params = parseInput(roomParamsSchema, request.params);
    return roomService.getSpectators(params.roomId, user.id);
  });
}
