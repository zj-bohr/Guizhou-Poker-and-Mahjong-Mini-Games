import type { ContentModerator, ModerationResult, TextModerationInput } from './types';

const REJECT_MARKER = /\[(blocked|拒绝)\]/i;

/**
 * 仅用于本地开发与自动化测试。生产环境启动校验会拒绝该实现。
 * 内容包含 [blocked] 或 [拒绝] 时拒绝，便于手工验证“审核不通过不广播”。
 */
export class StubContentModerator implements ContentModerator {
  async checkText(input: TextModerationInput): Promise<ModerationResult> {
    if (REJECT_MARKER.test(input.content)) {
      return { decision: 'REJECT', traceId: 'stub-reject' };
    }
    return { decision: 'PASS', traceId: 'stub-pass' };
  }
}
