/**
 * 一次只跑一个的任务队列。中转同步先停旧连接、中间要等好几步才放上新的，
 * 两次叠在一起时先放上的那批会没人管，同一个主机 id 的两批连接互相顶下线。
 * 前一个任务失败不影响后面的。
 */
export function createSerialQueue(): (task: () => Promise<void>) => Promise<void> {
  let tail: Promise<void> = Promise.resolve()
  return (task) => {
    const run = tail.then(task)
    tail = run.catch(() => {})
    return run
  }
}
