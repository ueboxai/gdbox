import type { Api, Model, ThinkingLevel } from '@earendil-works/pi-ai'

/**
 * 尽量不思考时该传给 pi 的档位。对话、单发请求、语音通话和 Sky 共用这一份。
 *
 * Claude 那条路把 `off` 当成一个认不出的档位：自适应思考的型号按最高档想，按预算思考的
 * 型号算出来的 `max_tokens` 是 null，请求直接被拒。不传才是关（pi 会发 thinking: disabled）。
 * 关不掉的模型（有的 Claude、直连 OpenAI 的 GPT-6）用最低档。
 *
 * `off` 不在 pi 的类型里但运行时认，所以要断言一下。
 */
export function quietest(
  model: Pick<Model<Api>, 'api' | 'thinkingLevelMap'>
): ThinkingLevel | undefined {
  if (model.thinkingLevelMap?.off === null) return 'low'
  return model.api === 'anthropic-messages' ? undefined : ('off' as unknown as ThinkingLevel)
}
