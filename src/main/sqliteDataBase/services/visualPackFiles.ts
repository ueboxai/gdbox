/**
 * 图像搜索安装包里的文件，由 scripts/build-asset-search-pack.py 生成。
 *
 * 换模型或运行环境时改 PACK_VERSION，连同下面的清单一起换：旧版盒子还在下旧目录里的文件，
 * 服务器上已有的版本目录不能覆盖。
 */

export const PACK_VERSION = 'v1'

/** 运行环境的压缩包，装的时候解压到 runtime/ */
export const RUNTIME_ZIP = 'runtime.zip'

/** 压缩包解开后的大小 */
export const UNPACKED_BYTES = 516031295

export interface PackFile {
  path: string
  size: number
  sha256: string
}

export const PACK_FILES: readonly PackFile[] = [
  {
    path: 'model/NOTICE',
    size: 220,
    sha256: 'dbf495fc39b899597c6c7c100b8baba40e56b555c4607a7e92395b33abd9b7b9'
  },
  {
    path: 'model/preprocessor_config.json',
    size: 394,
    sha256: 'd14ba2ee3fd816f3de8abaddc31953565128eaf37c73ad4bed32101a98465aff'
  },
  {
    path: 'model/config.json',
    size: 537,
    sha256: '172e39dbf0143b8fe22d2f08921730eb8c397967e58cb37d133161e28aa34104'
  },
  {
    path: 'model/special_tokens_map.json',
    size: 636,
    sha256: 'baec30ea10906f16adb8c18af7a34023002c1746542612b8b41c9f09e1351351'
  },
  {
    path: 'model/LICENSE',
    size: 11369,
    sha256: '5885003de3936c27b6fbffeb714071bed536939786229c5dac2732aa3c4144eb'
  },
  {
    path: 'model/tokenizer_config.json',
    size: 47164,
    sha256: '14afe629fe4959b9e0d51e1852b8d9f7ad074f90a1a7125a4fcdd17f06e78fc8'
  },
  {
    path: 'model/tokenizer.json',
    size: 34363039,
    sha256: 'cb9140fae3ac5122c972d37adf83e1248471a38147ad76f8215c8872c6fd8322'
  },
  {
    path: RUNTIME_ZIP,
    size: 149232285,
    sha256: '2273d09df5b6a0649fb8afaa107e4f39d8a260ee6cd5778697886b11b4cd9ed9'
  },
  {
    path: 'model/model.safetensors',
    size: 1763150180,
    sha256: '55e1e7f67201f98bc25d92bee14a9c20913ec94a0dbc5c2a5591bc7b2210151b'
  }
]
