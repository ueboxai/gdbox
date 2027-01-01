/** 普通档位按强度排序。Codex 的两种运行模式只能显式选择，不能从普通档位自动升上去。 */
export const STANDARD_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const STANDARD_THINKING_CHOICES = ['auto', 'off', ...STANDARD_EFFORTS] as const
export const CODEX_MODES = ['ultra', 'persistent'] as const
export const CODEX_EFFORTS = [...STANDARD_EFFORTS, ...CODEX_MODES] as const
export const THINKING_CHOICES = [...STANDARD_THINKING_CHOICES, ...CODEX_MODES] as const
export type ThinkingLevelChoice = (typeof THINKING_CHOICES)[number]

export function isCodexMode(level: string): level is (typeof CODEX_MODES)[number] {
  return CODEX_MODES.some((mode) => mode === level)
}
