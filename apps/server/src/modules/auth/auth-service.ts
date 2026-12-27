import { randomInt } from 'node:crypto';
import type { PrismaClient, User } from '@prisma/client';
import type { Env } from '../../config/env';
import { Errors } from '../../errors';
import { signAccessToken } from './jwt';
import type { WeChatLoginClient } from './wechat';

export interface PublicUser {
  id: string;
  nickname: string;
  avatarUrl: string | null;
}

export interface LoginResult {
  token: string;
  expiresIn: number;
  user: PublicUser;
}

export function toPublicUser(user: Pick<User, 'id' | 'nickname' | 'avatarUrl'>): PublicUser {
  return {
    id: user.id,
    nickname: user.nickname,
    avatarUrl: user.avatarUrl,
  };
}

function defaultNickname(): string {
  return `玩家${randomInt(1000, 10_000)}`;
}

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: Env,
    private readonly wechatClient: WeChatLoginClient,
  ) {}

  async loginWithCode(code: string): Promise<LoginResult> {
    const { openid } = await this.wechatClient.code2Session(code);
    return this.loginByOpenid(openid, defaultNickname());
  }

  async devLogin(devUserKey: string): Promise<LoginResult> {
    if (!this.config.AUTH_DEV_LOGIN || this.config.NODE_ENV === 'production') {
      throw Errors.notFound();
    }
    const openid = `dev:${devUserKey}`;
    return this.loginByOpenid(openid, `玩家-${devUserKey}`);
  }

  async me(userId: string): Promise<PublicUser> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.unauthenticated('用户不存在，请重新登录');
    return toPublicUser(user);
  }

  private async loginByOpenid(openid: string, nickname: string): Promise<LoginResult> {
    const user = await this.prisma.user.upsert({
      where: { openid },
      update: {},
      create: { openid, nickname },
    });
    return {
      token: signAccessToken(user.id, this.config.JWT_SECRET, this.config.JWT_TTL_SECONDS),
      expiresIn: this.config.JWT_TTL_SECONDS,
      user: toPublicUser(user),
    };
  }
}
