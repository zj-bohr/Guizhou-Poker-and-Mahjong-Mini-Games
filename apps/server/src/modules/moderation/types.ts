export type ModerationDecision = 'PASS' | 'REJECT';

export interface ModerationResult {
  decision: ModerationDecision;
  traceId?: string;
}

export interface TextModerationInput {
  openid: string;
  content: string;
  scene: number;
}

export interface ContentModerator {
  checkText(input: TextModerationInput): Promise<ModerationResult>;
}

/** 内容安全服务不可用或返回异常时抛出，由调用方按失败关闭处理。 */
export class ModerationProviderError extends Error {
  constructor(message = '内容安全服务异常') {
    super(message);
    this.name = 'ModerationProviderError';
  }
}
