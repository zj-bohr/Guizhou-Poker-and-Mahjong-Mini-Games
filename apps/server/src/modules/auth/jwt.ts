import jwt from 'jsonwebtoken';
import { Errors } from '../../errors';

const JWT_ISSUER = 'piandaoshui-family-entertainment';
const JWT_ALGORITHM = 'HS256';

export function signAccessToken(userId: string, secret: string, ttlSeconds: number): string {
  return jwt.sign({}, secret, {
    algorithm: JWT_ALGORITHM,
    issuer: JWT_ISSUER,
    subject: userId,
    expiresIn: ttlSeconds,
  });
}

export function verifyAccessToken(token: string, secret: string): string {
  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
      issuer: JWT_ISSUER,
    });
    if (typeof decoded === 'string' || typeof decoded.sub !== 'string' || decoded.sub.length === 0) {
      throw new Error('invalid token payload');
    }
    return decoded.sub;
  } catch {
    throw Errors.unauthenticated('登录状态已失效，请重新登录');
  }
}
