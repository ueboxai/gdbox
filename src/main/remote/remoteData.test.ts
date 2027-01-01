import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { DELEGATED_ANSWER } from '../../shared/agentQuestion'

import { answerItem, readRemoteChat } from './remoteData'

const questions = [
  { header: '题材', question: '先定题材', multiSelect: false, options: [] },
  { header: '画风', question: '再定画风', multiSelect: false, options: [] }
]

describe('answerItem', () => {
  it('答了的每问一项；交给 Agent 定的那问是空的；自动选的标出来', () => {
    expect(
      answerItem(questions, { action: 'accept', answers: ['修仙', DELEGATED_ANSWER], auto: true })
    ).toEqual({
      kind: 'answer',
      answers: [
        { header: '题材', text: '修仙' },
        { header: '画风', text: '' }
      ],
      auto: true
    })
  })

  it('整张交给 Agent 定：每问都是空的；取消的、还没答的不画', () => {
    expect(answerItem(questions, { action: 'decline' })?.answers.map((a) => a.text)).toEqual([
      '',
      ''
    ])
    expect(answerItem(questions, { action: 'cancel' })).toBeNull()
    expect(answerItem(questions, {})).toBeNull()
  })
})

describe('readRemoteChat', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('回复里有答过的提问：给时间线，提问的结果排在它发生的位置', async () => {
    dir = mkdtempSync(join(tmpdir(), 'remote-data-'))
    mkdirSync(join(dir, 'chat-history', 'sessions'), { recursive: true })
    writeFileSync(
      join(dir, 'chat-history', 'chat-sessions.json'),
      JSON.stringify({ sessions: [{ id: 'c1', title: 't', updatedAt: 1 }] })
    )
    writeFileSync(
      join(dir, 'chat-history', 'sessions', 'c1.json'),
      JSON.stringify({
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            content: '好了',
            status: 'done',
            agentProcess: [
              { type: 'tool-call', data: { function: { name: 'ask_user' } } },
              {
                type: 'question',
                data: { toolCallId: 'q1', questions, action: 'accept', answers: ['修仙', 'Q版'] }
              },
              { type: 'text', data: { text: '好了' } }
            ]
          }
        ]
      })
    )

    const messages = await readRemoteChat(dir, 'c1')
    expect(messages?.[0].timeline).toEqual([
      { kind: 'tool', name: 'ask_user' },
      {
        kind: 'answer',
        answers: [
          { header: '题材', text: '修仙' },
          { header: '画风', text: 'Q版' }
        ]
      },
      { kind: 'text', text: '好了' }
    ])
  })

  it('调用工具前后说的话分成两段；过程和正文对不上就照正文给', async () => {
    dir = mkdtempSync(join(tmpdir(), 'remote-data-'))
    mkdirSync(join(dir, 'chat-history', 'sessions'), { recursive: true })
    writeFileSync(
      join(dir, 'chat-history', 'chat-sessions.json'),
      JSON.stringify({ sessions: [{ id: 'c1', title: 't', updatedAt: 1 }] })
    )
    const agentProcess = [
      { type: 'text', data: { text: '先新建' } },
      { type: 'text', data: { text: '文件。' } },
      { type: 'tool-call', data: { function: { name: 'run_shell_command' } } },
      { type: 'tool-call', data: { function: { name: 'run_shell_command' } } },
      { type: 'text', data: { text: '已取消' } }
    ]
    writeFileSync(
      join(dir, 'chat-history', 'sessions', 'c1.json'),
      JSON.stringify({
        messages: [
          { id: 'a1', role: 'assistant', content: '先新建文件。已取消', agentProcess },
          { id: 'a2', role: 'assistant', content: '改过的正文', agentProcess }
        ]
      })
    )

    const messages = await readRemoteChat(dir, 'c1')
    expect(messages?.map((message) => message.text)).toEqual([
      '先新建文件。\n\n已取消',
      '改过的正文'
    ])
  })

  it('过程里没记正文：时间线末尾补上消息的正文，手机上回答不会没了', async () => {
    dir = mkdtempSync(join(tmpdir(), 'remote-data-'))
    mkdirSync(join(dir, 'chat-history', 'sessions'), { recursive: true })
    writeFileSync(
      join(dir, 'chat-history', 'chat-sessions.json'),
      JSON.stringify({ sessions: [{ id: 'c1', title: 't', updatedAt: 1 }] })
    )
    writeFileSync(
      join(dir, 'chat-history', 'sessions', 'c1.json'),
      JSON.stringify({
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            content: '最终回答',
            status: 'done',
            agentProcess: [
              { type: 'question', data: { questions, action: 'decline' } },
              { type: 'tool-call', data: { function: { name: 'godot_check' } } }
            ]
          }
        ]
      })
    )

    const messages = await readRemoteChat(dir, 'c1')
    expect(messages?.[0].timeline?.map((item) => item.kind)).toEqual(['answer', 'tool', 'text'])
    expect(messages?.[0].timeline?.at(-1)).toEqual({ kind: 'text', text: '最终回答' })
  })
})
