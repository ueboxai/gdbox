import { beforeEach, describe, expect, it, vi } from 'vitest'
import { aiAPI, parseFollowUpSuggestions } from './ai'

const chatCompletion = vi.fn()

beforeEach(() => {
  chatCompletion.mockReset()
  Object.assign(window.api, { ai: { chatCompletion } })
})

describe('parseFollowUpSuggestions', () => {
  it('解析 JSON 代码块，多给了也只取第一条有效建议', () => {
    expect(
      parseFollowUpSuggestions(
        '```json\n{"followUps":[null, "  ", "“打开这首诗”", "打开这首诗", "再写一首"]}\n```'
      )
    ).toEqual(['打开这首诗'])
  })

  it('兼容不支持结构化输出的模型返回的编号列表，也只显示一条', () => {
    expect(
      parseFollowUpSuggestions('可以继续问：\n1. 给个具体示例\n2、有哪些风险？\n- 如何验收？')
    ).toEqual(['给个具体示例'])
  })

  it('明确返回空数组时，不把附带的解释当成建议', () => {
    expect(parseFollowUpSuggestions('{"followUps":[]}\n- 任务已结束')).toEqual([])
  })

  it('普通解释文本不会被误当成建议', () => {
    expect(parseFollowUpSuggestions('我暂时无法生成结构化追问。')).toEqual([])
  })

  it('超长或多行建议整条跳过，保留下一条完整短句', () => {
    const invalid = ['打开\n关闭', '打开\r关闭', '打开\u2028关闭', '长'.repeat(97)]
    const limit = '字'.repeat(96)
    expect(parseFollowUpSuggestions(JSON.stringify({ followUps: invalid }))).toEqual([])
    expect(parseFollowUpSuggestions(JSON.stringify([...invalid, limit]))).toEqual([limit])
    expect(parseFollowUpSuggestions(`1. ${'more '.repeat(240)}\n2. 下一步`)).toEqual(['下一步'])
  })
})

describe('getFollowUpSuggestions', () => {
  it('请求至多一条建议，模型未遵循数量限制时也不会返回多条', async () => {
    chatCompletion.mockResolvedValue({
      success: true,
      data: { content: '1. 展开第一点\n2. 给出验证步骤' }
    })

    await expect(
      aiAPI.getFollowUpSuggestions({ userMessage: '怎么修？', assistantMessage: '先定位原因。' })
    ).resolves.toEqual(['展开第一点'])

    expect(chatCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        // 不关思考的话，输出上限可能全被思考吃掉，建议是空的
        reasoning: 'off',
        responseFormat: expect.objectContaining({
          type: 'json_schema',
          json_schema: expect.objectContaining({
            name: 'follow_ups',
            strict: true,
            schema: expect.objectContaining({
              properties: { followUps: expect.objectContaining({ maxItems: 1 }) }
            })
          })
        })
      })
    )
  })

  it('补全失败时不影响主回复', async () => {
    chatCompletion.mockRejectedValue(new Error('offline'))
    await expect(
      aiAPI.getFollowUpSuggestions({ userMessage: '怎么修？', assistantMessage: '先定位原因。' })
    ).resolves.toEqual([])
  })
})
