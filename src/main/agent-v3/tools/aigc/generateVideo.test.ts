/** @vitest-environment node */
import { mkdtemp, rm, truncate, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { getSharp } from '../../../utils/sharpLoader'

/**
 * 这一组守的是「花钱的工具别把钱花错地方」：
 * 参考图是本地路径要在发请求**之前**拦掉、失败时要说清额度扣没扣、
 * 存盘失败不能把已经付过钱的结果扔掉。
 */

const generateVideo = vi.fn()
const resumeVideo = vi.fn()
const readSettings = vi.fn()
const downloadAndSaveAIGCAsset = vi.fn()

vi.mock('../../../ai/video', () => ({
  generateVideo: (...args: unknown[]) => generateVideo(...args),
  resumeVideo: (...args: unknown[]) => resumeVideo(...args),
  // 任务号的打包格式是真实现，不该 mock —— 用户要照着它复制粘贴
  encodeVideoJob: (job: { id: string; providerId?: string }) =>
    job.providerId ? `${job.providerId}:${job.id}` : job.id,
  supportsReferenceMedia: (api: string | undefined) => api !== 'minimax-video',
  // 样片令牌同理，用户要照着它复制粘贴
  decodeVideoDraft: (token: string) => {
    const [providerId, modelId, id] = token.split(':')
    return providerId && modelId && id ? { providerId, modelId, id } : null
  }
}))
const readSettingsSync = vi.fn((): unknown => ({ version: 3, providers: [], roles: {} }))
vi.mock('../../../ai/store', () => ({
  readSettings: () => readSettings(),
  readSettingsSync: () => readSettingsSync()
}))
vi.mock('../../../services/aigc/assetSaver', () => ({
  downloadAndSaveAIGCAsset: (...args: unknown[]) => downloadAndSaveAIGCAsset(...args)
}))

const checkScope = vi.fn()
const sessionAttachment = vi.fn()
vi.mock('../../core/promptAttachments', () => ({ isSessionAttachment: sessionAttachment }))
vi.mock('../../core/projectTargetContext', () => ({ getCurrentSessionId: () => 'chat' }))
vi.mock('../builtin/accessScope', () => ({
  assertInAccessScope: (path: string) => checkScope(path)
}))

const isObjectStorageReady = vi.fn()
const uploadMediaFile = vi.fn()
const mediaUrlFor = vi.fn()
const readObjectStorageConfig = vi.fn()
vi.mock('../../../services/objectStorage/objectStorageService', () => ({
  isObjectStorageReady: () => isObjectStorageReady(),
  readObjectStorageConfig: () => readObjectStorageConfig(),
  uploadMediaFile: (...args: unknown[]) => uploadMediaFile(...args),
  mediaUrlFor: (...args: unknown[]) => mediaUrlFor(...args),
  isPrivateEndpoint: (url: string) => /\/\/(127\.|192\.168\.|localhost)/.test(url)
}))

import { createGenerateVideoTool } from './generateVideo'

const tool = createGenerateVideoTool()

async function run(args: Record<string, unknown>): Promise<unknown> {
  return await tool.execute('c1', args)
}

/** 工具的正文都在 content 里的 text 分片上 */
const textOf = (result: unknown): string =>
  (result as { content: { type: string; text?: string }[] }).content
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('\n')

const detailsOf = (result: unknown): Record<string, unknown> =>
  (result as { details: Record<string, unknown> }).details

const contentOf = (result: unknown): { type: string }[] =>
  (result as { content: { type: string }[] }).content

const VIDEO_PROVIDER = {
  id: 'ark-seedance',
  displayName: '火山方舟 Seedance',
  kind: 'video',
  videoApi: 'ark-video',
  protocol: 'openai-completions',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
  apiKey: { kind: 'none' },
  models: [{ id: 'doubao-seedance-2-5-260628' }]
}

beforeEach(() => {
  vi.clearAllMocks()
  checkScope.mockResolvedValue(undefined)
  readSettings.mockResolvedValue({
    version: 3,
    providers: [VIDEO_PROVIDER],
    roles: { video: { providerId: 'ark-seedance', modelId: 'doubao-seedance-2-5-260628' } }
  })
  generateVideo.mockResolvedValue({
    url: 'https://cdn.example/out.mp4',
    job: { id: 'cgt-20260414-abc', providerId: 'ark-seedance' },
    usage: 411300
  })
  downloadAndSaveAIGCAsset.mockResolvedValue({
    success: true,
    localPath: 'C:\\vault\\AIGC\\video\\猫.mp4',
    assetKey: 'AIGC_video_1'
  })
})

describe('参数与前置检查', () => {
  // defineTool 把 isError 的结果**抛出去**（pi 只认抛异常），所以这里断言 rejects
  it('本地路径的参考图在发请求之前就拦掉 —— 等厂商报错要几十秒', async () => {
    await expect(run({ prompt: '猫', reference_images: ['C:/shots/a.png'] })).rejects.toThrow(
      /C:\/shots\/a\.png/
    )
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('指定的模型不存在时把可选清单报回去，不拿绑定的顶上', async () => {
    await expect(run({ prompt: '猫', model: 'sora' })).rejects.toThrow(/doubao-seedance-2-5-260628/)
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('参考图的用法原样传下去 —— 首帧和风格参考出来的东西完全不同', async () => {
    await run({
      prompt: '猫',
      reference_images: [{ path: 'https://cdn/a.png', role: 'reference' }]
    })

    expect(generateVideo.mock.calls[0][0].images).toEqual([
      { url: 'https://cdn/a.png', role: 'reference' }
    ])
  })

  it('首尾帧各带自己的 role，且按首 → 尾 → 参考排好', async () => {
    await run({
      prompt: '从白天到黑夜',
      reference_images: [
        { path: 'https://cdn/style.png', role: 'reference' },
        { path: 'https://cdn/night.png', role: 'last_frame' },
        { path: 'https://cdn/day.png', role: 'first_frame' }
      ]
    })

    expect(generateVideo.mock.calls[0][0].images).toEqual([
      { url: 'https://cdn/day.png', role: 'first_frame' },
      { url: 'https://cdn/night.png', role: 'last_frame' },
      { url: 'https://cdn/style.png', role: 'reference' }
    ])
  })

  it('只给尾帧、或首/尾帧给了两张，在发请求之前拦下', async () => {
    await expect(
      run({ prompt: '猫', reference_images: [{ path: 'https://cdn/b.png', role: 'last_frame' }] })
    ).rejects.toThrow(/尾帧/)
    await expect(
      run({ prompt: '猫', reference_images: ['https://cdn/a.png', 'https://cdn/b.png'] })
    ).rejects.toThrow(/首帧只能给一张/)
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('参考视频和参考音频原样传下去', async () => {
    await run({
      prompt: '参考视频 1 的运镜',
      reference_images: [{ path: 'https://cdn/a.png', role: 'reference' }],
      reference_videos: ['https://cdn/cam.mp4', 'asset://asset-1'],
      reference_audios: ['https://cdn/bgm.mp3']
    })

    const payload = generateVideo.mock.calls[0][0]
    expect(payload.videos).toEqual(['https://cdn/cam.mp4', 'asset://asset-1'])
    expect(payload.audios).toEqual(['https://cdn/bgm.mp3'])
  })

  describe('本地参考视频走对象存储', () => {
    let dir: string
    let clip: string

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'uebox-refvideo-'))
      clip = join(dir, 'shot.mp4')
      await writeFile(clip, Buffer.alloc(1024))
      isObjectStorageReady.mockResolvedValue(true)
      readObjectStorageConfig.mockResolvedValue({
        endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
        publicBaseUrl: ''
      })
      uploadMediaFile.mockResolvedValue({ key: 'uebox-media/abc.mp4', reused: false })
      mediaUrlFor.mockResolvedValue(
        'https://bucket.oss-cn-hangzhou.aliyuncs.com/uebox-media/abc.mp4?sig'
      )
    })
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true })
    })

    /** 截图里那个误会的根：模型以为视频当不了参考，只剩截图一条路。缺的其实只是一个桶 */
    it('没配对象存储时在扣费之前拦下，并引导用户去「偏好设置 → 对象存储」', async () => {
      isObjectStorageReady.mockResolvedValue(false)

      await expect(run({ prompt: '猫', reference_videos: [clip] })).rejects.toThrow(
        /偏好设置 → 对象存储[\s\S]*测试连接/
      )
      expect(uploadMediaFile).not.toHaveBeenCalled()
      expect(generateVideo).not.toHaveBeenCalled()
    })

    it('配了就先传上去，把换来的链接交给厂商；直链原样保留、顺序不变', async () => {
      await run({ prompt: '猫', reference_videos: ['https://cdn/a.mp4', clip] })

      expect(uploadMediaFile.mock.calls[0][0]).toBe(clip)
      expect(generateVideo.mock.calls[0][0].videos).toEqual([
        'https://cdn/a.mp4',
        'https://bucket.oss-cn-hangzhou.aliyuncs.com/uebox-media/abc.mp4?sig'
      ])
    })

    it('方舟不收的格式（.avi）连对象存储都不碰，直接说要转格式', async () => {
      await expect(
        run({ prompt: '猫', reference_videos: ['D:/renders/shot.avi'] })
      ).rejects.toThrow(/mp4 \/ mov/)
      expect(isObjectStorageReady).not.toHaveBeenCalled()
      expect(generateVideo).not.toHaveBeenCalled()
    })

    it('对象存储是内网地址时拦下 —— 方舟从公网拉不到，而且不白传', async () => {
      readObjectStorageConfig.mockResolvedValue({
        endpoint: 'http://192.168.1.5:9000',
        publicBaseUrl: ''
      })

      await expect(run({ prompt: '猫', reference_videos: [clip] })).rejects.toThrow(/内网/)
      expect(uploadMediaFile).not.toHaveBeenCalled()
      expect(generateVideo).not.toHaveBeenCalled()
    })

    it('套餐存储（uebox）不看留在配置里的旧桶地址：旧桶是内网也照传', async () => {
      readObjectStorageConfig.mockResolvedValue({
        preset: 'uebox',
        endpoint: 'http://192.168.1.5:9000',
        publicBaseUrl: ''
      })

      await run({ prompt: '猫', reference_videos: [clip] })
      expect(uploadMediaFile).toHaveBeenCalled()
      expect(generateVideo).toHaveBeenCalled()
    })

    it('选的是不收参考视频的厂商时，传之前就拦下', async () => {
      readSettings.mockResolvedValue({
        version: 3,
        providers: [{ ...VIDEO_PROVIDER, id: 'minimax', videoApi: 'minimax-video' }],
        roles: { video: { providerId: 'minimax', modelId: 'doubao-seedance-2-5-260628' } }
      })

      await expect(run({ prompt: '猫', reference_videos: [clip] })).rejects.toThrow(/只收图片/)
      expect(isObjectStorageReady).not.toHaveBeenCalled()
      expect(uploadMediaFile).not.toHaveBeenCalled()
    })

    it('上传途中按停止立刻放手，不说成上传失败', async () => {
      uploadMediaFile.mockReturnValue(new Promise(() => {}))
      const controller = new AbortController()
      const pending = tool.execute(
        'c1',
        { prompt: '猫', reference_videos: [clip] },
        controller.signal
      )
      await vi.waitFor(() => expect(uploadMediaFile).toHaveBeenCalled())
      controller.abort(new Error('stopped'))

      await expect(pending).rejects.not.toThrow(/测试连接/)
      expect(generateVideo).not.toHaveBeenCalled()
    })

    it('上传失败时说清没扣费，并指到测试连接', async () => {
      uploadMediaFile.mockRejectedValue(new Error('403 AccessDenied'))

      await expect(run({ prompt: '猫', reference_videos: [clip] })).rejects.toThrow(
        /没有扣费[\s\S]*403 AccessDenied[\s\S]*测试连接/
      )
      expect(generateVideo).not.toHaveBeenCalled()
    })
  })

  it('首帧和参考视频/音频不能一起给', async () => {
    await expect(
      run({
        prompt: '猫',
        reference_images: ['https://cdn/a.png'],
        reference_videos: ['https://cdn/cam.mp4']
      })
    ).rejects.toThrow(/互斥/)
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('参考音频不是 wav / mp3 时在发请求之前拦下', async () => {
    await expect(
      run({
        prompt: '猫',
        reference_videos: ['https://cdn/cam.mp4'],
        reference_audios: ['C:/a.flac']
      })
    ).rejects.toThrow(/wav \/ mp3/)
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('没给用法时按首帧走，与厂商文档的缺省一致', async () => {
    await run({ prompt: '猫', reference_images: ['https://cdn/a.png'] })

    expect(generateVideo.mock.calls[0][0].images[0].role).toBe('first_frame')
  })

  it('没指定的参数一律不传，交给厂商用自己的缺省值', async () => {
    await run({ prompt: '猫' })

    const payload = generateVideo.mock.calls[0][0]
    expect(payload).not.toHaveProperty('duration')
    expect(payload).not.toHaveProperty('resolution')
    expect(payload).not.toHaveProperty('audio')
  })
})

describe('ToAPIs Muse Video 2', () => {
  const muse = {
    ...VIDEO_PROVIDER,
    id: 'relay-api-example-video',
    videoApi: 'relay-video',
    displayName: '我的中转站',
    baseUrl: 'https://api.toapis.cn/v1',
    models: [{ id: 'muse-video-2' }]
  }
  const binding = { providerId: muse.id, modelId: muse.models[0].id }
  const configured = { version: 3, providers: [VIDEO_PROVIDER, muse], roles: { video: binding } }
  beforeEach(() => {
    readSettings.mockResolvedValue(configured)
    generateVideo.mockResolvedValue({
      url: 'https://cdn.example/out.mp4',
      job: { id: 'tsk_vid_1', providerId: muse.id },
      usage: null
    })
  })

  it('指定模型时按所选服务商处理，首尾帧可以与多模态参考混用，公网链接无需存储', async () => {
    readSettings.mockResolvedValue({
      ...configured,
      roles: { video: { providerId: VIDEO_PROVIDER.id, modelId: VIDEO_PROVIDER.models[0].id } }
    })
    const result = await run({
      model: 'muse-video-2',
      prompt: '参考 @Image1 和 @Audio1，按 @File1 修改 @Video1',
      video_mode: 'edit',
      reference_images: [
        { path: 'https://cdn.example/ref.png', role: 'reference' },
        { path: 'https://cdn.example/last.png', role: 'last_frame' },
        'https://cdn.example/first.png'
      ],
      reference_videos: ['https://cdn.example/clip.mp4'],
      reference_audios: ['https://cdn.example/audio.wav'],
      reference_documents: ['https://cdn.example/file.pdf'],
      audio: false,
      ratio: '3:2'
    })
    expect(generateVideo.mock.calls[0][0]).toMatchObject({
      ...binding,
      videoMode: 'edit',
      images: [
        { url: 'https://cdn.example/first.png', role: 'first_frame' },
        { url: 'https://cdn.example/last.png', role: 'last_frame' },
        { url: 'https://cdn.example/ref.png', role: 'reference' }
      ],
      videos: ['https://cdn.example/clip.mp4'],
      audios: ['https://cdn.example/audio.wav'],
      documents: ['https://cdn.example/file.pdf'],
      audio: false,
      ratio: '3:2'
    })
    expect(isObjectStorageReady).not.toHaveBeenCalled()
    expect(detailsOf(result)).toMatchObject({
      model: '我的中转站:muse-video-2',
      job_id: 'relay-api-example-video:tsk_vid_1',
      asset_key: 'AIGC_video_1'
    })
  })

  it('访问范围收窄时只放行本会话的附件，仍然走对象存储', async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), 'uebox-muse-attachment-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const image = join(dir, 'attached.png')
    await writeFile(image, 'attached')
    checkScope.mockResolvedValue('outside UE scope')
    sessionAttachment.mockResolvedValueOnce(true).mockResolvedValue(false)
    isObjectStorageReady.mockResolvedValue(true)
    readObjectStorageConfig.mockResolvedValue({ endpoint: 'https://storage.example' })
    uploadMediaFile.mockResolvedValue({ key: 'image' })
    mediaUrlFor.mockResolvedValue('https://cdn.example/image.png')
    await run({ prompt: '图生视频', reference_images: [image] })
    expect(sessionAttachment).toHaveBeenCalledWith('chat', image)
    await expect(
      run({ prompt: '图生视频', reference_images: [join(tmpdir(), 'other.png')] })
    ).rejects.toThrow('outside UE scope')
    expect(uploadMediaFile).toHaveBeenCalledOnce()
    expect(generateVideo).toHaveBeenCalledOnce()
  })

  it('最后一份 PDF 越界时，整批不上传、不发起生成', async () => {
    const image = join(tmpdir(), 'allowed.webp')
    const pdf = join(tmpdir(), 'outside.pdf')
    checkScope.mockImplementation(async (path: string) =>
      path === pdf ? 'outside UE scope' : undefined
    )
    isObjectStorageReady.mockResolvedValue(true)
    await expect(
      run({ prompt: '参考文件', reference_images: [image], reference_documents: [pdf] })
    ).rejects.toThrow('outside UE scope')
    expect(checkScope).toHaveBeenCalledWith(pdf)
    expect(uploadMediaFile).not.toHaveBeenCalled()
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('通过已有对象存储上传本地图片、音视频、PDF，复用同一文件并保留引用顺序', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'uebox-muse-'))
    try {
      const paths = ['start.webp', 'clip.mov', 'audio.mp3', 'file.pdf'].map((name) =>
        join(dir, name)
      )
      for (const path of paths) await writeFile(path, 'test')
      const [image, video, audio, pdf] = paths
      isObjectStorageReady.mockResolvedValue(true)
      readObjectStorageConfig.mockResolvedValue({ endpoint: 'https://storage.example' })
      uploadMediaFile.mockImplementation(async (path: string) => ({ key: basename(path) }))
      mediaUrlFor.mockImplementation(async (key: string) => `https://cdn.example/${key}`)
      await run({
        prompt: '用 @File1 续写 @Video1',
        video_mode: 'extend',
        reference_images: [image, { path: image, role: 'reference' }],
        reference_videos: [video, 'https://cdn.example/b.mp4'],
        reference_audios: [audio],
        reference_documents: [pdf]
      })
      expect(uploadMediaFile.mock.calls.map(([path]) => path)).toEqual(paths)
      expect(generateVideo.mock.calls[0][0]).toMatchObject({
        ...binding,
        videoMode: 'extend',
        images: [
          { url: 'https://cdn.example/start.webp', role: 'first_frame' },
          { url: 'https://cdn.example/start.webp', role: 'reference' }
        ],
        videos: ['https://cdn.example/clip.mov', 'https://cdn.example/b.mp4'],
        audios: ['https://cdn.example/audio.mp3'],
        documents: ['https://cdn.example/file.pdf']
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('本地参考图没有存储时明确提示，不能回退 base64', async () => {
    isObjectStorageReady.mockResolvedValue(false)
    await expect(
      run({ prompt: '海浪', reference_images: [join(tmpdir(), 'a.jpg')] })
    ).rejects.toThrow(/Muse Video 2[\s\S]*偏好设置 → 对象存储/)
    expect(uploadMediaFile).not.toHaveBeenCalled()
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it.each([
    { reference_videos: ['asset://clip'] },
    { reference_audios: ['http://127.0.0.1/a.wav'] },
    { reference_documents: [join(tmpdir(), 'script.docx')] },
    { reference_images: ['data:image/png;base64,YQ=='] },
    { video_mode: 'extend' },
    { ratio: '5:4', reference_images: [join(tmpdir(), 'first.png')] },
    { duration: 31, reference_videos: [join(tmpdir(), 'clip.mp4')] }
  ])('不合法的素材或组合 %# 在上传之前拦下', async (input) => {
    await expect(run({ prompt: '海浪', ...input })).rejects.toThrow()
    expect(isObjectStorageReady).not.toHaveBeenCalled()
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('其他服务商不能静默忽略编辑指令、PDF 或新增比例', async () => {
    for (const option of [
      { video_mode: 'edit' },
      { reference_documents: ['https://cdn.example/a.pdf'] },
      { ratio: '2:3' }
    ]) {
      await expect(run({ model: 'seedance', prompt: '海浪', ...option })).rejects.toThrow(
        /当前协议不支持.*视频中转型号/
      )
    }
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('说明输入时长计费，停止后带回任务令牌，不承诺取消或退款', async () => {
    readSettingsSync.mockReturnValueOnce(configured)
    const active = createGenerateVideoTool()
    expect(active.description).toContain('按输出视频与所有参考视频的总秒数计费')
    generateVideo.mockImplementationOnce(
      async (request: { onSubmitted: (token: string, api: string) => void }) => {
        request.onSubmitted('relay-api-example-video:tsk_vid_1', 'relay-video')
        return new Promise(() => {})
      }
    )
    const controller = new AbortController()
    const pending = active.execute('c1', { prompt: '海浪' }, controller.signal)
    await vi.waitFor(() => expect(generateVideo).toHaveBeenCalled())
    controller.abort()
    await expect(pending).rejects.toThrow(
      /不会取消任务.*resume_job_id=relay-api-example-video:tsk_vid_1/
    )
  })
})

describe('产出与存盘', () => {
  it('存进素材库并把路径放进 video_path，对话窗口靠它播放', async () => {
    const result = await run({ prompt: '一只猫跳上桌子' })

    expect(downloadAndSaveAIGCAsset).toHaveBeenCalledWith(
      'https://cdn.example/out.mp4',
      'video',
      expect.objectContaining({ defaultExt: '.mp4' })
    )
    expect(detailsOf(result).video_path).toBe('C:\\vault\\AIGC\\video\\猫.mp4')
    expect(detailsOf(result).job_id).toBe('ark-seedance:cgt-20260414-abc')
  })

  /**
   * 钱已经花了，视频还在厂商那儿挂着几小时。这时候把结果扔掉换一句报错，
   * 是最差的处理 —— 至少要把那个还能用的临时地址交出去。
   */
  it('存盘失败不算整次失败，临时地址与它的时效一起报出来', async () => {
    downloadAndSaveAIGCAsset.mockResolvedValue({ success: false, error: '磁盘已满' })

    const result = await run({ prompt: '猫' })

    expect(textOf(result)).toContain('https://cdn.example/out.mp4')
    expect(textOf(result)).toContain('几小时后失效')
    expect(detailsOf(result).save_error).toBe('磁盘已满')
  })

  it('不把视频塞回上下文，但要指路 analyze_video —— 后端有这条能力，别说自己瞎', async () => {
    const result = await run({ prompt: '猫' })

    // 视频没有能进上下文的形式，content 里不该有 image 分片
    expect(contentOf(result).some((part) => part.type === 'image')).toBe(false)
    expect(textOf(result)).toContain('analyze_video')
    expect(textOf(result)).toContain('C:\\vault\\AIGC\\video\\猫.mp4')
  })
})

/**
 * 与 3D 同一条止血通道，而且更迫切：视频按秒计费，一条 1080p 扔掉的钱
 * 比 3D 大一个量级。
 */
describe('续跑已经付过钱的任务', () => {
  it('给了任务号就直接取货，一次都不重新提交', async () => {
    resumeVideo.mockResolvedValue({
      url: 'https://cdn.example/out.mp4',
      job: { id: 'cgt-9', providerId: 'ark-seedance' },
      usage: null
    })

    const result = await run({ resume_job_id: 'ark-seedance:cgt-9' })

    expect(resumeVideo.mock.calls[0][0].jobId).toBe('ark-seedance:cgt-9')
    expect(generateVideo, '续跑不该再提交一次').not.toHaveBeenCalled()
    expect(textOf(result)).toContain('未重新扣费')
  })

  it('续跑时其余生成参数一律忽略', async () => {
    resumeVideo.mockResolvedValue({
      url: 'https://cdn.example/out.mp4',
      job: { id: 'cgt-9', providerId: 'ark-seedance' },
      usage: null
    })

    await run({ resume_job_id: 'ark-seedance:cgt-9', prompt: '不相干的猫', duration: 15 })

    expect(generateVideo).not.toHaveBeenCalled()
  })

  /** 任务号要在**成功**的返回里也给出来 —— 后面存盘再出问题还能靠它取回 */
  it('正常生成也把带厂商的任务号报出来', async () => {
    const result = await run({ prompt: '猫' })

    expect(detailsOf(result).job_id).toBe('ark-seedance:cgt-20260414-abc')
    expect(textOf(result)).toContain('ark-seedance:cgt-20260414-abc')
  })
})

describe('失败时的话术', () => {
  /**
   * 提交成功之后的任何失败，额度都已经扣掉了。不点破这一点，模型默认会
   * 建议「再试一次」—— 一次失败会变成三次扣费。
   */
  it('任务失败时提醒额度已扣、别直接重试', async () => {
    generateVideo.mockRejectedValue(new Error('视频生成任务失败：内容审核未通过'))

    await expect(run({ prompt: '猫' })).rejects.toThrow(/不要直接重试/)
  })

  it('超时同样提醒，因为任务已经提交出去了', async () => {
    generateVideo.mockRejectedValue(new Error('视频生成超过 30 分钟仍未完成。'))

    await expect(run({ prompt: '猫' })).rejects.toThrow(/额度多半已经扣掉/)
  })

  /** 配置问题重试没有意义，要把方向指对 */
  it('没配接口形状时说明是配置问题，不是提示词问题', async () => {
    generateVideo.mockRejectedValue(new Error('Provider「x」没有指定视频接口形状。'))

    await expect(run({ prompt: '猫' })).rejects.toThrow(/配置问题，不是提示词问题/)
  })
})

it('说明里不提 GDBox 没有的工具', () => {
  expect(tool.description).not.toMatch(/sequence_render|Movie Render Queue/)
  expect(tool.description).toContain('--write-movie')
})

describe('说明里的扣费口径', () => {
  it('绑的是 Box Plan：失败、超时退回，开始生成后取消不退；别的来源保持「失败也扣」', () => {
    expect(tool.description).toContain('**按秒 × 分辨率计费，失败也扣**')
    readSettingsSync.mockReturnValueOnce({
      version: 3,
      providers: [],
      roles: { video: { providerId: 'creator-plan-video', modelId: 'uebox-video' } }
    })
    const plan = createGenerateVideoTool()
    expect(plan.description).toContain('失败、超时退回；开始生成后取消不退')
    expect(plan.description).not.toContain('取消都退回')
    expect(plan.description).not.toContain('失败也扣')
  })
})

describe('套餐任务提交之后按停止', () => {
  it('中止说明里带上任务号和怎么接着取 —— 外层的中止处理比工具自己的错误先返回', async () => {
    generateVideo.mockImplementationOnce(
      async (request: { onSubmitted?: (token: string) => void }) => {
        request.onSubmitted?.('creator-plan-video:task_1')
        return new Promise(() => {})
      }
    )
    const controller = new AbortController()
    const pending = tool.execute('c1', { prompt: '猫' }, controller.signal)
    await vi.waitFor(() => expect(generateVideo).toHaveBeenCalled())
    controller.abort()
    await expect(pending).rejects.toThrow(/套餐任务.*resume_job_id=creator-plan-video:task_1/)
  })

  it('直连厂商不说成套餐任务，也不承诺会取消', async () => {
    generateVideo.mockImplementationOnce(
      async (request: { onSubmitted: (token: string, api: string) => void }) => {
        request.onSubmitted('kling:task_2', 'kling-video')
        return new Promise(() => {})
      }
    )
    const controller = new AbortController()
    const pending = tool.execute('c1', { prompt: '猫' }, controller.signal)
    await vi.waitFor(() => expect(generateVideo).toHaveBeenCalled())
    controller.abort()
    await expect(pending).rejects.toThrow(/^(?!.*套餐).*不会取消任务.*resume_job_id=kling:task_2/s)
  })
})

describe('多型号视频中转', () => {
  const relay = {
    ...VIDEO_PROVIDER,
    id: 'relay-example-video',
    videoApi: 'relay-video',
    models: [
      'seedance-2-5',
      'seedance-2-6',
      'kling-v3',
      'kling-4.0',
      'viduq3',
      'grok-video-1.0',
      'wan3.0-video',
      'pixverse-v7'
    ].map((id) => ({ id }))
  }
  const configured = {
    version: 3,
    providers: [relay],
    roles: { video: { providerId: relay.id, modelId: 'seedance-2-5' } }
  }
  beforeEach(() => {
    readSettings.mockResolvedValue(configured)
    generateVideo.mockResolvedValue({
      url: 'https://cdn.example/out.mp4',
      job: { id: 't', providerId: relay.id },
      usage: null
    })
  })
  it('只提示实际可选的型号，模糊指定多个版本时须先选定', async () => {
    readSettingsSync.mockReturnValueOnce(configured)
    const active = createGenerateVideoTool()
    expect(active.description).toContain('seedance-2-6')
    expect(active.description).not.toContain('viduq3-mix')
    await expect(run({ prompt: '日出', model: 'seedance' })).rejects.toThrow(
      /seedance-2-5.*seedance-2-6/
    )
    expect(generateVideo).not.toHaveBeenCalled()
  })
  it('保留关键帧顺序、分镜时长、主体分组和续写来源', async () => {
    const path = 'https://cdn.example/look.jpg'
    const shots = [{ prompt: '转身', duration: 3 }]
    const subjects = [{ name: '主角', images: [1] }]
    await run({
      prompt: '转身',
      model: 'kling-4.0',
      reference_images: ['last_frame', 'keyframe', 'first_frame'].map((role) => ({ path, role }))
    })
    await run({ prompt: '转身', model: 'kling-v3', shots, resolution: '4k' })
    await run({
      prompt: '转身',
      model: 'viduq3',
      subjects,
      reference_images: [{ path, role: 'reference' }]
    })
    await run({
      prompt: '转身',
      model: 'grok-video-1.0',
      video_mode: 'extend',
      source_job_id: relay.id + ':t'
    })
    await run({
      prompt: '日出',
      model: 'wan3.0-video',
      reference_link: 'https://example.com/page',
      duration: -1
    })
    await run({ prompt: '日出', model: 'pixverse-v7', duration: 60 })
    const calls = generateVideo.mock.calls.map(([v]) => v)
    expect(calls[0].images).toEqual(
      ['first_frame', 'keyframe', 'last_frame'].map((role) => ({ url: path, role }))
    )
    expect(calls[1]).toMatchObject({ shots, resolution: '4k' })
    expect(calls[2]).toMatchObject({ subjects })
    expect(calls[3]).toMatchObject({ videoMode: 'extend', sourceJobId: relay.id + ':t' })
    expect(calls[4]).toMatchObject({ referenceLink: 'https://example.com/page', duration: -1 })
    expect(calls[5]).toMatchObject({ duration: 60 })
  })
  it('无效的分镜、任务来源和草稿选项在上传前拦截', async () => {
    const reference_images = [join(tmpdir(), 'first.jpg')]
    await expect(
      run({
        prompt: '走路',
        model: 'kling-v3',
        reference_images,
        shots: [{ prompt: '进门', duration: 1 }]
      })
    ).rejects.toThrow(/分镜/)
    await expect(
      run({
        prompt: '走路',
        model: 'grok-video-1.0',
        reference_images,
        source_job_id: 'other:t',
        video_mode: 'extend'
      })
    ).rejects.toThrow(/服务商/)
    await expect(
      run({ prompt: '走路', draft: true, reference_images, resolution: '4k' })
    ).rejects.toThrow(/480p/)
    expect(isObjectStorageReady).not.toHaveBeenCalled()
    expect(generateVideo).not.toHaveBeenCalled()
  })
  it('Seedance 2.5 样片可显式转成 4k，生成样片时不自动提交正片', async () => {
    const token = relay.id + ':seedance-2-5:t'
    generateVideo.mockResolvedValueOnce({
      url: 'https://cdn.example/draft.mp4',
      job: { id: 't', providerId: relay.id },
      usage: null,
      draft: { token, expiresAt: null }
    })
    const draft = await run({ prompt: '日出', draft: true })
    expect(detailsOf(draft).draft_id).toBe(token)
    expect(textOf(draft)).toContain('4k')
    expect(generateVideo).toHaveBeenCalledOnce()
    await run({ draft_id: token, resolution: '4k' })
    expect(generateVideo.mock.calls[1][0]).toMatchObject({
      draftId: 't',
      modelId: 'seedance-2-5',
      resolution: '4k',
      providerId: relay.id
    })
  })
})

describe('ToAPIs 可灵 4.5', () => {
  const modelId = 'kling-4.5-preview'
  const direct = {
    ...VIDEO_PROVIDER,
    id: 'kling-video',
    displayName: '可灵视频',
    videoApi: 'kling-video',
    models: [{ id: modelId }]
  }
  const relay = {
    ...VIDEO_PROVIDER,
    id: 'relay-api-example-video',
    displayName: '我的中转站',
    videoApi: 'relay-video',
    baseUrl: 'https://api.toapis.cn/v1',
    models: [{ id: 'muse-video-2' }, { id: modelId }]
  }
  const binding = { providerId: relay.id, modelId }
  const configured = { version: 3, providers: [direct, relay], roles: { video: binding } }
  beforeEach(() => {
    readSettings.mockResolvedValue(configured)
    generateVideo.mockResolvedValue({
      url: 'https://cdn.example/out.mp4',
      job: { id: 'task_1', providerId: relay.id },
      usage: null
    })
  })

  it('工具说明不推介特定中转品牌或硬编码服务商 ID', () => {
    readSettingsSync.mockReturnValueOnce(configured)
    const active = createGenerateVideoTool()
    expect(active.description).not.toMatch(/toapis/i)
    expect(JSON.stringify(active.parameters)).not.toMatch(/toapis/i)
  })

  it('同名时选择已绑定来源，显式指定时服从服务商 ID 或显示名', async () => {
    readSettingsSync.mockReturnValueOnce(configured)
    expect(createGenerateVideoTool().description).toContain('样片与转正片分别收费')
    await run({ model: modelId, prompt: '云海' })
    await run({ model: 'kling', prompt: '云海' })
    await run({ model: 'kling-video:' + modelId, prompt: '云海' })
    readSettings.mockResolvedValue({
      ...configured,
      roles: { video: { providerId: direct.id, modelId } }
    })
    await run({ model: '我的中转站:' + modelId, prompt: '云海' })
    await run({ model: 'relay-api-example-video:' + modelId, prompt: '云海' })
    expect(generateVideo.mock.calls.map(([request]) => request.providerId)).toEqual([
      relay.id,
      relay.id,
      direct.id,
      relay.id,
      relay.id
    ])
  })

  it('未绑定时拒绝猜测同名型号的付费来源', async () => {
    readSettings.mockResolvedValue({ ...configured, roles: {} })
    await expect(run({ model: modelId, prompt: '云海' })).rejects.toThrow(
      /kling-video:kling-4.5-preview.*relay-api-example-video:kling-4.5-preview/
    )
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('公网参考图不走上传，多图保持顺序，样片令牌能用原服务商转正片', async () => {
    const token = 'relay-api-example-video:kling-4.5-preview:task_1'
    generateVideo.mockResolvedValueOnce({
      url: 'https://cdn.example/draft.mp4',
      job: { id: 'task_1', providerId: relay.id },
      usage: null,
      draft: { token, expiresAt: 1893456000000 }
    })
    const paths = ['https://cdn.example/b.jpg', 'https://cdn.example/a.png']
    const draft = await run({
      prompt: '@image_1 融入 @image_2',
      resolution: '480p',
      reference_images: paths.map((path) => ({ path, role: 'reference' }))
    })
    expect(generateVideo.mock.calls[0][0]).toMatchObject({
      ...binding,
      images: paths.map((url) => ({ url, role: 'reference' }))
    })
    expect(isObjectStorageReady).not.toHaveBeenCalled()
    expect(detailsOf(draft).draft_id).toBe(token)
    readSettings.mockResolvedValue({
      ...configured,
      roles: { video: { providerId: direct.id, modelId } }
    })
    await run({ draft_id: token })
    expect(generateVideo.mock.calls[1][0]).toMatchObject({
      ...binding,
      draftId: 'task_1',
      prompt: '',
      onSubmitted: expect.any(Function)
    })
  })

  it.each([
    { reference_videos: [join(tmpdir(), 'clip.mp4')] },
    { reference_audios: ['https://cdn.example/a.mp3'] },
    { reference_images: [join(tmpdir(), 'a.webp')] },
    { reference_images: ['data:image/png;base64,YQ=='] },
    { reference_images: ['http://localhost/a.jpg'] },
    {
      reference_images: [
        join(tmpdir(), 'a.jpg'),
        { path: join(tmpdir(), 'b.png'), role: 'reference' }
      ]
    }
  ])('不支持的参考素材或组合 %# 在上传前就拒绝', async (args) => {
    await expect(run({ prompt: '云海', ...args })).rejects.toThrow()
    expect(isObjectStorageReady).not.toHaveBeenCalled()
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('先检查所有本地图片的格式、体积和尺寸，合规图片才用对象存储公网链接', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'uebox-toapis-kling-'))
    try {
      isObjectStorageReady.mockResolvedValue(true)
      readObjectStorageConfig.mockResolvedValue({ endpoint: 'https://storage.example' })
      uploadMediaFile.mockResolvedValue({ key: 'first.png' })
      mediaUrlFor.mockResolvedValue('https://cdn.example/first.png')
      const first = join(dir, 'first.png')
      const last = join(dir, 'last.jpg')
      const sharp = await getSharp()
      const createImage = (width: number, height: number): Promise<Buffer> =>
        sharp({ create: { width, height, channels: 3, background: 'black' } })
          .png()
          .toBuffer()
      await writeFile(first, await createImage(300, 750))
      const frames = {
        prompt: '推进',
        reference_images: [first, { path: last, role: 'last_frame' }]
      }
      await writeFile(last, 'not an image')
      await expect(run(frames)).rejects.toThrow(/JPG 或 PNG/)
      await truncate(last, 30 * 1024 * 1024 + 1)
      await expect(run(frames)).rejects.toThrow(/30 MB/)
      for (const [width, height] of [
        [299, 300],
        [751, 300]
      ]) {
        await writeFile(last, await createImage(width, height))
        await expect(run(frames)).rejects.toThrow(/宽高/)
      }
      expect(uploadMediaFile).not.toHaveBeenCalled()
      expect(generateVideo).not.toHaveBeenCalled()
      await run({ prompt: '推进', reference_images: [first] })
      expect(uploadMediaFile).toHaveBeenCalledOnce()
      expect(generateVideo.mock.calls[0][0]).toMatchObject({
        ...binding,
        images: [{ url: 'https://cdn.example/first.png', role: 'first_frame' }]
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('可灵样片转正片', () => {
  it('480p 样片的结果里带上 draft_id 和截止时间，并说明转正片要另付钱', async () => {
    generateVideo.mockResolvedValueOnce({
      url: 'https://cdn.example/draft.mp4',
      job: { id: '893605946402811985', providerId: 'kling-video' },
      usage: 5,
      draft: {
        token: 'kling-video:kling-4.5-preview:959936926239691806',
        expiresAt: Date.UTC(2027, 0, 4)
      }
    })

    const result = await run({ prompt: '猫', resolution: '480p' })

    expect(detailsOf(result).draft_id).toBe('kling-video:kling-4.5-preview:959936926239691806')
    expect(textOf(result)).toMatch(/draft_id=kling-video:kling-4\.5-preview:959936926239691806/)
    expect(textOf(result)).toMatch(/另付一次/)
  })

  it('只给 draft_id 时按令牌里的厂商和型号转正片，不要提示词', async () => {
    await run({ draft_id: 'kling-video:kling-4.5-preview:959936926239691806' })

    expect(generateVideo).toHaveBeenCalledTimes(1)
    expect(generateVideo.mock.calls[0][0]).toMatchObject({
      prompt: '',
      draftId: '959936926239691806',
      providerId: 'kling-video',
      modelId: 'kling-4.5-preview'
    })
  })

  it('draft_id 格式不对时不提交', async () => {
    await expect(run({ draft_id: '959936926239691806' })).rejects.toThrow(/格式不对/)
    expect(generateVideo).not.toHaveBeenCalled()
  })

  it('draft_id 带了参考素材时不提交 —— 正片沿用样片的画面', async () => {
    await expect(
      run({
        draft_id: 'kling-video:kling-4.5-preview:959936926239691806',
        reference_images: ['https://cdn/a.png']
      })
    ).rejects.toThrow(/reference_images/)
    expect(generateVideo).not.toHaveBeenCalled()
  })
})
