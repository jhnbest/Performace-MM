/**
 * 客户端密码摘要工具：PBKDF2-HMAC-SHA256（高迭代）+ 基于账号的确定性盐。
 *
 * 用途：
 *   - 在无 HTTPS 环境下，把「弱的 md5 摘要」升级为「慢哈希摘要」，缓解被嗅探摘要的离线爆破。
 *   - 输出为 64 位小写十六进制，并与后端 crypto.scrypt 的输入约定保持一致。
 *
 * 实现双通道：
 *   - Web Crypto（crypto.subtle）仅在「安全上下文」（HTTPS 或 http://localhost）可用；
 *   - 生产若为纯 HTTP（非安全上下文），crypto.subtle 为 undefined，会抛
 *     "Cannot read properties of undefined (reading 'digest')"，
 *     故这里内置一套纯 JS 的 SHA-256/HMAC/PBKDF2 作为兜底，两者算法一致、输出完全相同。
 */

// PBKDF2 迭代次数默认（须与后端约定一致）
const DEFAULT_ITERATIONS = 100000
// PBKDF2 派生长度（字节），与后端 scrypt 输入长度约定一致
const DERIVED_BYTES = 32

const enc = new TextEncoder()

/**
 * 计算登录/改密所需的密码强摘要。
 * @param {string} account 账号（用于派生确定性盐，保证跨账号差异）
 * @param {string} password 明文密码
 * @param {number} [iterations=100000] PBKDF2 迭代次数
 * @returns {Promise<string>} 64 位小写十六进制 PBKDF2-HMAC-SHA256 摘要
 */
export async function computePasswordDigest (account, password, iterations = DEFAULT_ITERATIONS) {
  // 安全上下文：优先使用 Web Crypto（异步非阻塞、原生实现）
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      return await webCryptoDigest(account, password, iterations)
    } catch (e) {
      // Web Crypto 异常时静默降级到纯 JS 实现，保证 Login 不受影响
      console.warn('Web Crypto 不可用，回退纯 JS 实现：', e)
    }
  }
  // 纯 HTTP / 降级路径：使用纯 JS 实现（同步，无需安全上下文）
  return jsDigest(account, password, iterations)
}

/**
 * Web Crypto 实现：对账号做 SHA-256 得盐，再用 PBKDF2-HMAC-SHA256 派生密钥。
 */
async function webCryptoDigest (account, password, iterations) {
  // 确定性盐：对账号做 SHA-256，保证跨账号差异、无需额外传输或存储
  const salt = await crypto.subtle.digest('SHA-256', enc.encode(String(account)))
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt,
      iterations: iterations
    },
    baseKey,
    DERIVED_BYTES * 8
  )
  return bytesToHex(new Uint8Array(bits))
}

/**
 * 纯 JS 实现：与 Web Crypto 产出完全一致的 PBKDF2-HMAC-SHA256 摘要。
 * 供非安全上下文（纯 HTTP 生产）使用，不依赖 window.crypto.subtle。
 */
function jsDigest (account, password, iterations) {
  // 确定性盐：SHA-256(account)（与 Web Crypto 通道相同）
  const salt = sha256(enc.encode(String(account)))
  const dk = pbkdf2HmacSha256(enc.encode(password), salt, iterations, DERIVED_BYTES)
  return bytesToHex(dk)
}

/* -------------------------------------------------------------------------- *
 * 以下为纯 JS 的 SHA-256 / HMAC-SHA256 / PBKDF2 实现（无第三方依赖）
 * -------------------------------------------------------------------------- */

// SHA-256 第 64 个轮常量
const K = Uint32Array.of(
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5,
  0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
)

// 循环右移
function rotr (x, n) {
  return (x >>> n) | (x << (32 - n))
}

/**
 * 计算 SHA-256 摘要。
 * @param {Uint8Array} data 输入字节
 * @returns {Uint8Array} 32 字节摘要
 */
function sha256 (data) {
  const bitLen = data.length * 8
  // 填充：0x80 + 0 填充 + 64 位长度（这里数据量小，只写低 4 字节足够且为大端）
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(data)
  padded[data.length] = 0x80
  new DataView(padded.buffer).setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19

  for (let off = 0; off < paddedLen; off += 64) {
    const w = new Uint32Array(64)
    const dv = new DataView(padded.buffer, off, 64)
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0
      d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }

  const out = new Uint8Array(32)
  const ov = new DataView(out.buffer)
  ov.setUint32(0, h0, false); ov.setUint32(4, h1, false)
  ov.setUint32(8, h2, false); ov.setUint32(12, h3, false)
  ov.setUint32(16, h4, false); ov.setUint32(20, h5, false)
  ov.setUint32(24, h6, false); ov.setUint32(28, h7, false)
  return out
}

/**
 * 计算 HMAC-SHA256 摘要。
 * @param {Uint8Array} key 密钥
 * @param {Uint8Array} msg 消息
 * @returns {Uint8Array} 32 字节摘要
 */
function hmacSha256 (key, msg) {
  const BLOCK = 64
  const k = new Uint8Array(BLOCK)
  if (key.length > BLOCK) {
    const h = sha256(key)
    k.set(h, 0)
  } else {
    k.set(key, 0)
  }
  const ipad = new Uint8Array(BLOCK)
  const opad = new Uint8Array(BLOCK)
  for (let i = 0; i < BLOCK; i++) {
    ipad[i] = k[i] ^ 0x36
    opad[i] = k[i] ^ 0x5c
  }
  const inner = new Uint8Array(BLOCK + msg.length)
  inner.set(ipad, 0)
  inner.set(msg, BLOCK)
  const h1 = sha256(inner)
  const outer = new Uint8Array(BLOCK + 32)
  outer.set(opad, 0)
  outer.set(h1, BLOCK)
  return sha256(outer)
}

/**
 * 计算 PBKDF2-HMAC-SHA256。
 * @param {Uint8Array} password 密码字节
 * @param {Uint8Array} salt 盐字节
 * @param {number} iterations 迭代次数
 * @param {number} dkLen 派生长度（字节）
 * @returns {Uint8Array} 派生密钥
 */
function pbkdf2HmacSha256 (password, salt, iterations, dkLen) {
  const hLen = 32
  const blocks = Math.ceil(dkLen / hLen)
  const out = new Uint8Array(blocks * hLen)
  for (let block = 1; block <= blocks; block++) {
    // U1 = PRF(P, S || INT_32_BE(block))
    const saltBlock = new Uint8Array(salt.length + 4)
    saltBlock.set(salt, 0)
    new DataView(saltBlock.buffer).setUint32(salt.length, block >>> 0, false)
    let u = hmacSha256(password, saltBlock)
    const t = new Uint8Array(hLen)
    t.set(u, 0)
    for (let it = 1; it < iterations; it++) {
      u = hmacSha256(password, u)
      for (let i = 0; i < hLen; i++) t[i] ^= u[i]
    }
    out.set(t, (block - 1) * hLen)
  }
  return out.slice(0, dkLen)
}

// 小写十六进制
function bytesToHex (bytes) {
  let hex = ''
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0')
  return hex
}