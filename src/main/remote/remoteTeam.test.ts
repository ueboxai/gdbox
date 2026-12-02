/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'

import type { TeamStateView } from '../../shared/agentTeam'
import { toRemoteTeam } from './remoteTeam'

function view(patch: Partial<TeamStateView> = {}): TeamStateView {
  return {
    objective: '做一个霓虹射击小游戏',
    verdict: null,
    verdictStale: false,
    deliveries: 0,
    members: [
      {
        name: 'Axing',
        persona: '程序\n负责玩法',
        tier: 'standard',
        readOnly: false,
        hiredAt: 1,
        model: { providerId: 'p', modelId: 'opus' }
      },
      { name: 'Mo', persona: '美术', tier: 'standard', readOnly: false, hiredAt: 1 },
      { name: 'Qa', persona: '测试', tier: 'standard', readOnly: true, hiredAt: 1 },
      { name: 'Lin', persona: '音效', tier: 'standard', readOnly: false, hiredAt: 1 }
    ],
    board: [
      { id: 't1', title: '主角移动', owner: 'Axing', status: 'doing', deps: [], updatedAt: 1 },
      { id: 't2', title: '敌人', status: 'todo', deps: [], updatedAt: 1 }
    ],
    mail: [],
    jobs: [
      {
        id: 'j1',
        member: 'Mo',
        brief: '画主角',
        startedAt: 10,
        endedAt: 20,
        outcome: 'done',
        report: '# 主角立绘\n画好了'
      },
      {
        id: 'j2',
        member: 'Qa',
        brief: '试玩一遍',
        startedAt: 11,
        endedAt: 21,
        outcome: 'stopped',
        reason: '编辑器崩了'
      },
      { id: 'j3', member: 'Axing', brief: '写主角移动\n细节……', startedAt: 30 }
    ],
    live: {
      running: ['producer', 'axing'],
      waiting: [],
      awaited: ['axing'],
      assignments: [{ member: 'axing', text: '写主角移动', since: 30 }],
      recent: [
        { member: 'axing', text: '调用 read_local_file a.gd', at: 31 },
        { member: 'axing', text: '调用 write_local_file scripts/player.gd', at: 32 }
      ]
    },
    ...patch
  } as TeamStateView
}

describe('toRemoteTeam', () => {
  it('谁在干什么、交了什么、停在哪：按此刻在跑和派活记录推出来', () => {
    const team = toRemoteTeam(view())
    expect(team.producer).toBe('waiting')
    expect(team.awaiting).toEqual(['Axing'])
    expect(team.members).toEqual([
      {
        name: 'Axing',
        role: '程序',
        model: 'opus',
        status: 'working',
        activity: '调用 write_local_file scripts/player.gd',
        assignment: '写主角移动'
      },
      { name: 'Mo', role: '美术', status: 'delivered' },
      { name: 'Qa', role: '测试', status: 'stopped', reason: '编辑器崩了' },
      { name: 'Lin', role: '音效', status: 'idle' }
    ])
  })

  it('派活记录新的在前，标题优先取报告的标题；报告原文不在这里给', () => {
    const team = toRemoteTeam(view())
    expect(team.jobs.map((job) => [job.id, job.title, job.hasReport])).toEqual([
      ['j3', '写主角移动', false],
      ['j2', '试玩一遍', false],
      ['j1', '主角立绘', true]
    ])
    expect(JSON.stringify(team)).not.toContain('画好了')
  })

  it('这次运行没跑过团队（没有 live）：没人在跑，停下的活重开过就不算停着', () => {
    const team = toRemoteTeam(
      view({
        live: undefined,
        jobs: [
          {
            id: 'j2',
            member: 'Qa',
            brief: '试玩',
            startedAt: 11,
            endedAt: 21,
            outcome: 'stopped',
            reopenedAt: 40
          }
        ]
      })
    )
    expect(team.producer).toBe('idle')
    expect(team.members.map((member) => member.status)).toEqual(['idle', 'idle', 'idle', 'idle'])
  })
})
